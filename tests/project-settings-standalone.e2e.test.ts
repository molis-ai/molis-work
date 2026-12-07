import { DEMO_PROJECT_ID, HOST_PLUGIN_IDS, openHomePluginStore, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultShelfHotKeys } from "@molis-ai/molis-work-module-shelf";
import { REVIEW_EVIDENCE } from "./fixtures/review-evidence.js";
import { projectRulesPage } from "./fixtures/project-review-entry.js";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { boardSnapshot } from "./fixtures/goal-application.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { projectReplicationOwner } from "@molis-ai/molis-work-module-projects";
import { PluginRuntime, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { ownersOf } from "./fixtures/isolated-host.js";
import { pageConfirmAnswerer } from "./fixtures/page-dialog-answers.js";
import { githubIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";

/** 项目设置 in the first place's list: from 960px the right end has no project, so this is where a person opens it (POLISH-05 as rewritten, POLISH-71). */
const PROJECT_SETTINGS = "[data-top-corner-list] [data-directory-open=project-settings]";

test("PCSYNC-20 missing plugin hints inspect actual local installations without starting or enabling code", { timeout: 60_000 }, async t => {
  let starts = 0, installed!: ReturnType<PluginRuntime["install"]>["install"];
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    // Build the durable facts before the resident starts, through the Home's only catalog owner.
    async prepareHome(homeDirectory) {
      await withMolisWorkProjectCatalog({ homeDirectory }, catalog => {
        const projects = catalog.listProjects(); assert.equal(projects.length, 1);
        const project = projects[0]!;
        // The Home's one install table (batch 109-3): a project's library keeps no installations of its own.
        const { db } = openHomePluginStore(homeDirectory);
        try {
          const repository = new SqlitePluginRuntimeRepository(db);
          // A built-in integration is one of the Host's own plugins (`HOST_PLUGIN_IDS`): only code the Host's build owns installs it.
          const integration = { manifest: githubIntegrationManifest, async start() { starts++; throw new Error("inspection must not start plugin code"); }, async stop() {} };
          const runtime = new PluginRuntime(repository, undefined, { owners: ownersOf([integration], { ids: HOST_PLUGIN_IDS }), scope: "project" });
          installed = runtime.install({ definition: integration, grants: [], deployment: "local" }).install;
          repository.save({ ...installed, state: "disabled" });
        } finally { db.close(); }
        const fixture = openTestSqlite(join(homeDirectory, "projects", "catalog.db"));
        try {
          const owner = projectReplicationOwner(fixture, { spaceId: ensureStorageSpace(homeDirectory).spaceId, authorize: () => {}, excludedProjectIds: [] });
          const value = owner.read(project.project_id)!;
          owner.apply(project.project_id, { ...value, plugins: ["goals", githubIntegrationManifest.plugin_uuid, "missing.example.plugin", "missing." + "x".repeat(180), "pages"].sort() });
        } finally { fixture.close(); }
        assert.ok(catalog.projectPluginRequirements(project.project_id).some(plugin => plugin.plugin_id === "missing.example.plugin" && !plugin.installed));
      });
    },
  }); if (!browser) return;
  const { databasePath, projectId, origin, navigate, command, sessionId, click, waitFor, evaluate } = browser;
  assert.ok(projectId);
  const initialSettings = await fetch(origin + `/projects/${projectId}/settings/general?embed=1`);
  assert.equal(initialSettings.status, 200);
  assert.match(await initialSettings.text(), /data-project-missing-plugins/);
  await navigate(() => command("Page.navigate", { url: origin + `/projects/${projectId}/` }, sessionId));
  await click(PROJECT_SETTINGS);
  await waitFor("!!document.querySelector('[data-project-missing-plugins]') && !document.body.dataset.navigationPending");
  const hint = await evaluate<string>("document.querySelector('[data-project-missing-plugins]').textContent");
  assert.match(hint, /missing\.example\.plugin/);assert.doesNotMatch(hint, new RegExp(githubIntegrationManifest.plugin_uuid));
  assert.doesNotMatch(hint, /pages/);assert.equal(starts, 0);
  await mkdir(".impeccable/qa/review", { recursive: true });
  for (const width of [1440, 1024, 390]) for (const theme of ["light", "dark"]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await evaluate(`localStorage.setItem('molis-work:theme',${JSON.stringify(theme)});dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:${JSON.stringify(theme)}}))`);
    assert.equal(await evaluate("document.documentElement.dataset.resolvedTheme"), theme);
    await evaluate("document.querySelector('[data-project-missing-plugins]').scrollIntoView({block:'center'})");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('[data-project-missing-plugins] .mw-setting-row')).every(row=>row.scrollWidth<=row.clientWidth)"), true);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('[data-project-missing-plugins] [data-slot=status]')).every(mark=>{const rect=mark.getBoundingClientRect();return rect.height<=22&&rect.width<80})"), true, "installation status must neither wrap vertically nor stretch into a full-width bar");
    const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(`.impeccable/qa/review/project-missing-plugins-${width}-${theme}.png`, Buffer.from(shot.data, "base64"));
  }
  // Read as the project reads its installations: the Home's rows, each read on a read-only connection of its own.
  const readonly = openTestSqlite(databasePath, { readonly: true });
  try { assert.deepEqual(pluginInstallRecords(readonly).get(installed.install_id), { ...installed, state: "disabled" }); }
  finally { readonly.close(); }
  const english = await (await fetch(origin + `/projects/${projectId}/settings/general?embed=1`, { headers: { "accept-language": "en" } })).text();
  assert.match(english, /Missing plugins/);assert.match(english, /Your synced content is kept/);
});

test("PCSYNC-15 project rename retains a stale browser draft after another device changes the name", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "user");if (!browser) return;
  const { origin, projectId, web, command, sessionId, navigate, evaluate, waitFor, click } = browser;
  await navigate(() => command("Page.navigate", { url: origin + `/projects/${projectId}/` }, sessionId));
  await click(PROJECT_SETTINGS);
  const form = '[data-work-surface=project-settings] [data-project-rename]';
  await waitFor(`!!document.querySelector('${form}') && !document.body.dataset.navigationPending`);
  const observed = await evaluate<string>(`document.querySelector('${form}').dataset.projectObservedName`);
  const changed = await web.post<{project:{display_name:string}}>(`/api/settings/projects/${projectId}/rename`, {
    display_name: "已同步的新名称", expected_display_name: observed,
  });
  assert.equal(changed.project.display_name, "已同步的新名称");
  await evaluate(`document.querySelector('${form} input[name=display_name]').value='未保存的草稿'`);
  await click(form + ' button[type=submit]');
  await waitFor(`!!document.querySelector('${form} .settings-form-error:not([hidden])')`);
  assert.equal(await evaluate(`document.querySelector('${form} input[name=display_name]').value`), "未保存的草稿");
  assert.equal(await evaluate(`document.querySelector('${form}').dataset.projectObservedName`), observed);
  assert.equal(await evaluate(`document.querySelector('${form} button[type=submit]').disabled`), false);
  const current = await web.get<{projects:Array<{project_id:string;display_name:string}>}>("/api/settings/projects");
  assert.equal(current.projects.find(row => row.project_id === projectId)?.display_name, "已同步的新名称");
});

// It walks every settings category in two layouts: about 27 s on a development Mac, about 60 s on the Linux CI runner.
test("settings serve complete category pages; the project gear opens them in the workbench stage", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, {}, undefined, undefined, true);
  if (!browser) return;
  const { origin, projectId, command, sessionId, evaluate, navigate, click, waitFor, reloadPage, goals } = browser;
  // T405-17B5-UI-02: correlate the existing timeout profile with the actual pane page reads.
  const paneReads: Array<{ url: string; started: number; finished?: number }> = [];
  const observePane = (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => {
    if (request.method !== "GET" || !request.url?.includes("workbenchPane=")) return;
    const read = { url: request.url, started: Date.now(), finished: undefined as number | undefined }; paneReads.push(read); if (paneReads.length > 12) paneReads.shift();
    response.once("finish", () => { read.finished = Date.now(); });
  };
  browser.server?.on("request", observePane);
  t.after(() => { browser.server?.off("request", observePane); });
  const prefix = `/projects/${projectId}`;
  for (const [path, content] of [["", "data-project-rename"], ["/general", "data-project-rename"], ["/guidance", "data-guidance-form"]]) {
    const response = await fetch(origin + prefix + "/settings" + path);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<body class="settings-page project-preferences-page"/);
    assert.ok(html.includes(content));
    assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ""), /data-tab-workspace|data-plugin-strip|data-project-settings-page-root/);
  }
  const rules = await fetch(origin + prefix + "/settings/rules?embed=1", { redirect: "manual" });
  assert.equal(rules.status, 302);
  const rulesLocation = new URL(rules.headers.get("location")!, origin);
  assert.equal(rulesLocation.pathname, "/settings/authorizations");
  assert.equal(rulesLocation.searchParams.get("project"), projectId);
  assert.equal(rulesLocation.searchParams.get("view"), "project-rules");
  await browser.setViewport(1440, 1000);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/" }, sessionId));
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await browser.openGoalFrame('.tree-node[data-select-goal="CORE"]');
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");
  await evaluate("document.querySelector('[data-tab-edge=right]').click()");
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  const storageKey = "molis-work-tab-workspace:" + projectId;
  const readState = `JSON.parse(localStorage.getItem(${JSON.stringify(storageKey)}))`;
  const before = await evaluate(readState);
  try { await click(PROJECT_SETTINGS); }
  catch (error) {
    const state = await command("Runtime.evaluate", { expression: "(()=>({surface:document.body?.dataset.desktopSurface,panes:[...document.querySelectorAll('[data-tab-pane]')].map(p=>({id:p.dataset.tabPane,current:p.querySelector('.tab-item[aria-current]')?.outerHTML.slice(0,200),goal:p.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal}))}))()", returnByValue: true }, sessionId, 1500).catch(observation => ({ unavailable: String(observation) }));
    t.diagnostic("T405 settings after split " + JSON.stringify({ paneReads, state })); throw error;
  }
  await waitFor("document.querySelector('#shell-directory-pane')?.dataset.desktopDirectory==='project-settings' && document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='project-settings' && !!document.querySelector('[data-work-surface=project-settings] [data-project-rename]') && !document.body.dataset.navigationPending");
  assert.equal(await evaluate(`document.querySelector('${PROJECT_SETTINGS}').hasAttribute('aria-busy')`), false);
  assert.equal(await evaluate("location.pathname.includes('/settings')"), false);
  assert.equal(await evaluate("document.body.classList.contains('settings-page')"), false);
  assert.equal(await evaluate("!!document.querySelector('[data-plugin-strip]')"), true);
  assert.equal(await evaluate(`document.querySelector('${PROJECT_SETTINGS}').getAttribute('aria-current')`), "page");
  assert.equal(await evaluate("!!document.querySelector('[data-directory-panel=project-settings] [data-project-rename]')"), false);
  const rhythm = await evaluate<{
    titleSize: number;
    cardRadius: string;
    rowPadding: number;
    navHeight: number;
    navBar: string;
    hasIcon: boolean;
    controlRight: boolean;
    iconLabelGap: number;
    labelFromStart: number;
  }>(`(() => {
    const title = document.querySelector('[data-work-surface=project-settings] h1');
    // The card is the section's rows: the section itself is the title (when it has one) over that card.
    const card = document.querySelector('[data-work-surface=project-settings] .settings-section > .mw-settings-section__rows');
    const row = document.querySelector('[data-work-surface=project-settings] .mw-setting-row');
    const copy = row?.querySelector('.mw-setting-row__copy');
    const value = row?.querySelector('.mw-setting-row__control');
    const nav = document.querySelector('[data-directory-panel=project-settings] [data-settings-section="general"]');
    const icon = nav?.querySelector('.mw-dir-row__icon');
    const label = nav?.querySelector('.mw-dir-row__copy');
    const cs = getComputedStyle(title);
    const cardCs = getComputedStyle(card);
    const rowCs = getComputedStyle(row);
    const before = getComputedStyle(nav, '::before');
    const iconBox = icon.getBoundingClientRect();
    const labelBox = label.getBoundingClientRect();
    const navBox = nav.getBoundingClientRect();
    return {
      titleSize: parseFloat(cs.fontSize),
      cardRadius: cardCs.borderTopLeftRadius,
      rowPadding: parseFloat(rowCs.paddingTop),
      navHeight: navBox.height,
      navBar: before.display === 'none' || before.content === 'none' || before.width === '0px' ? 'none' : before.width,
      hasIcon: !!icon,
      controlRight: value.getBoundingClientRect().x > copy.getBoundingClientRect().x,
      iconLabelGap: labelBox.x - iconBox.right,
      labelFromStart: labelBox.x - navBox.x,
    };
  })()`);
  // POLISH-29 (specs/screen-polish/p5-settings.md): the settings title is the 24px step and a category row is 32px high.
  assert.equal(rhythm.titleSize, 24, "settings title is 24px, got " + rhythm.titleSize);
  assert.equal(rhythm.cardRadius, "12px");
  assert.ok(rhythm.rowPadding >= 9 && rhythm.rowPadding <= 12, "setting rows stay compact like Codex, got " + rhythm.rowPadding);
  assert.equal(rhythm.navHeight, 32, "category rows are 32px high, got " + rhythm.navHeight);
  assert.equal(rhythm.navBar, "none");
  assert.equal(rhythm.hasIcon, true);
  assert.equal(rhythm.controlRight, true);
  assert.ok(rhythm.iconLabelGap >= 0 && rhythm.iconLabelGap <= 16, "category label sits next to its icon, gap " + rhythm.iconLabelGap);
  assert.ok(rhythm.labelFromStart < 48, "category label stays on the left, inset " + rhythm.labelFromStart);
  // POLISH-29: the text column is at most 760px and its left edge stays put — the same inset from the pane on every page,
  // not centred in whatever width the pane happens to have.
  const columnAlignment = async (paneSelector: string, docSelector: string) => evaluate<{ inset: number; width: number; pane: number }>(`(() => {
    const pane = document.querySelector(${JSON.stringify(paneSelector)});
    const doc = pane?.querySelector(${JSON.stringify(docSelector)});
    const p = pane.getBoundingClientRect();
    const d = doc.getBoundingClientRect();
    return { inset: d.left - p.left, width: d.width, pane: p.width };
  })()`);
  const workbenchColumn = await columnAlignment("[data-work-surface=project-settings] .settings-content", ".project-settings-page, .settings-document");
  assert.ok(workbenchColumn.pane > 900, "desktop settings pane is wider than the column, got " + workbenchColumn.pane);
  assert.ok(workbenchColumn.width <= 762, "settings column stays at most 760px, got " + workbenchColumn.width);
  assert.ok(workbenchColumn.inset >= 24 && workbenchColumn.inset <= 56, "workbench settings column starts at the pane's padding, inset " + workbenchColumn.inset);
  for (const [category, selector] of [["workspaces", "[data-directories-add]"], ["guidance", "[data-guidance-form]"], ["general", "[data-project-rename]"]]) {
    await click(`[data-directory-panel=project-settings] [data-settings-section="${category}"]`);
    // Each category is a page the server renders from the whole project view: 1–3 s here, longer when the machine is
    // busy (it failed about one run in five under parallel test load with the default 4 s).
    await waitFor(`!!document.querySelector('[data-work-surface=project-settings] ${selector}')`, 15_000);
    assert.equal(await evaluate("location.pathname.includes('/settings')"), false);
    assert.equal(await evaluate("document.body.classList.contains('settings-page')"), false);
    assert.equal(await evaluate(`!!document.querySelector('[data-directory-panel=project-settings] ${selector}')`), false);
  }
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.querySelector('#shell-directory-pane')?.dataset.desktopDirectory==='root' && document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty') && !document.querySelector('[data-tab-workspace]').dataset.exclusive");
  assert.equal(await evaluate("document.querySelectorAll('[data-tab-pane]').length"), 2);
  assert.equal(await evaluate(`document.querySelector('${PROJECT_SETTINGS}').hasAttribute('aria-current')`), false);
  const afterLeave = await evaluate(readState);
  assert.equal(afterLeave?.panes?.length, before?.panes?.length);
  assert.equal(afterLeave?.exclusive, null);
  await click(PROJECT_SETTINGS);
  await waitFor("document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='project-settings' && !!document.querySelector('[data-work-surface=project-settings] [data-project-rename]') && !document.body.dataset.navigationPending");
  await reloadPage();
  await waitFor("document.querySelector('#shell-directory-pane')?.dataset.desktopDirectory==='project-settings' && document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='project-settings' && !!document.querySelector('[data-work-surface=project-settings] [data-project-rename]')");
  assert.equal(await evaluate("document.querySelectorAll('[data-tab-pane]').length"), 2);
  // A settings address opened directly (address bar, bookmark) opens the workbench on that page (specs/artifact-positioning S6).
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/settings/general" }, sessionId));
  await waitFor("document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='project-settings' && !!document.querySelector('[data-work-surface=project-settings] [data-project-rename]')", 15_000);
  assert.equal(await evaluate("location.pathname"), prefix + "/");
  assert.equal(await evaluate("location.search"), "");
  assert.equal(await evaluate("document.body.classList.contains('settings-page')"), false);
  const projectPage = await columnAlignment("[data-work-surface=project-settings] .settings-content", ".project-settings-page, .settings-document");
  assert.ok(projectPage.pane > 900, "directly opened project settings pane is wider than the column, got " + projectPage.pane);
  assert.ok(projectPage.width <= 762, "directly opened project settings column stays at most 760px, got " + projectPage.width);
  assert.ok(Math.abs(projectPage.inset - workbenchColumn.inset) <= 1, "directly opened project settings column keeps the same left edge, inset " + projectPage.inset);
  await navigate(() => command("Page.navigate", { url: origin + "/settings/appearance" }, sessionId));
  await waitFor("document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='settings' && !!document.querySelector('[data-work-surface=settings] [data-settings-panel=appearance]')", 15_000);
  assert.equal(await evaluate("location.pathname"), prefix + "/", "a global settings address opens in the last opened project");
  assert.equal(await evaluate("document.body.classList.contains('settings-page')"), false);
  const globalPage = await columnAlignment("[data-work-surface=settings] .settings-content", ".settings-document, [data-settings-panel]");
  assert.ok(globalPage.pane > 900, "global settings pane is wider than the column, got " + globalPage.pane);
  assert.ok(globalPage.width <= 762, "global settings column stays at most 760px, got " + globalPage.width);
  assert.ok(Math.abs(globalPage.inset - workbenchColumn.inset) <= 1, "global settings column keeps the same left edge, inset " + globalPage.inset);
});

test("work planning is in neither project settings nor the Goal list (batch 41-2: the methods are Skills of the catalog)", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { origin, projectId, command, sessionId, evaluate, navigate, click, waitFor, goals } = browser;
  const prefix = `/projects/${projectId}`;
  await browser.setViewport(1440, 700);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/" }, sessionId));
  await waitFor("Boolean(document.body.dataset.desktopSurface) && document.body.classList.contains('immersive-workbench')");
  await click(PROJECT_SETTINGS);
  await waitFor("!document.body.classList.contains('settings-page') && document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='project-settings' && !!document.querySelector('[data-work-surface=project-settings] [data-project-rename]')");
  assert.equal(await evaluate("document.querySelector('[data-directory-panel=project-settings] [data-settings-section=\"planning\"]') == null"), true);
  await click('[data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals'");
  await goals.clientReady();
  await goals.waitFor("!!document.querySelector('[data-goal-canvas-shell]')");
  assert.equal(await goals.evaluate("document.querySelector('[data-open-work-planning], [data-goal-work-planning]') == null"), true);
  assert.equal(await evaluate("document.querySelector('[data-open-work-planning], [data-goal-work-planning]') == null"), true);
  assert.equal((await fetch(origin + prefix + "/settings/planning")).status, 404);
});

// Walks guidance + rules save/failure/reload cycles over the full demo workbench: ~32 s on Mac, ~64 s on Linux CI.
test("project settings preserve edits on failed saves and retain guidance and approval rule changes", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { origin, projectId, command, sessionId, evaluate, navigate, click, waitFor, reloadPage, goals } = browser;
  const prefix = `/projects/${projectId}`;
  const readGuidance = async () => (await (await fetch(origin + prefix + "/api/project-guidance")).json());
  const fill = async (selector: string, value: string) => evaluate(`(() => { const field=document.querySelector(${JSON.stringify(selector)}); field.value=${JSON.stringify(value)}; field.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await command("Network.enable", {}, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/settings/guidance" }, sessionId));
  await waitFor("!!document.querySelector('[data-work-surface=project-settings] [data-guidance-form]')", 15_000);
  await click('[data-guidance-kind="constraint"]');
  assert.equal(await evaluate("document.querySelector('[name=kind]').value"), "constraint");
  await fill('[name=content]', "用户数据只保存在本机。");
  await fill('[name=reason]', "明确项目的数据边界。");
  await command("Network.setBlockedURLs", { urls: [origin + prefix + "/api/project-guidance"] }, sessionId);
  await click('[data-guidance-form] button[type=submit]');
  await waitFor("!document.querySelector('[data-guidance-editor-error]').hidden");
  assert.equal(await evaluate("document.querySelector('[name=content]').value"), "用户数据只保存在本机。");
  assert.equal((await readGuidance()).entries.length, 0);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await click('[data-guidance-form] button[type=submit]');
  await waitFor("document.querySelector('[data-work-surface=project-settings] .guidance-entry')?.textContent.includes('用户数据只保存在本机。')", 15_000);
  const first = await readGuidance();
  assert.equal(first.entries[0].kind, "constraint");
  assert.equal(first.entries[0].content, "用户数据只保存在本机。");
  await waitFor("!!document.querySelector('[data-work-surface=project-settings] [data-guidance-edit]')", 15_000);
  await click("[data-guidance-edit]");
  await fill('[name=content]', "用户数据和备份只保存在本机。");
  await fill('[name=reason]', "将备份也纳入边界。");
  await click('[data-guidance-form] button[type=submit]');
  await waitFor("document.querySelector('[data-work-surface=project-settings] .guidance-entry')?.textContent.includes('用户数据和备份只保存在本机。')", 15_000);
  const edited = await readGuidance();
  assert.equal(edited.entries[0].revision, 2);
  assert.equal(edited.entries[0].content, "用户数据和备份只保存在本机。");
  assert.equal(edited.revisions.length, 2);
  await reloadPage();
  await waitFor("!!document.querySelector('[data-work-surface=project-settings] .guidance-entry')", 15_000);
  assert.match(await evaluate<string>("document.querySelector('.guidance-entry').textContent"), /用户数据和备份只保存在本机/);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/settings/rules" }, sessionId));
  const ruleForm = '[data-authorization-rule-form]';
  const rulePath = "/api/settings/authorizations/project-rules?project=" + encodeURIComponent(projectId!);
  await waitFor(`!!document.querySelector('${ruleForm}') && !document.querySelector('[data-authorization-rules-section]')?.hidden`, 15_000);
  const beforeRules = boardSnapshot(browser.store, DEMO_PROJECT_ID).cursor;
  const accepted = `document.querySelector('${ruleForm} [name=requires_person]').checked`;
  const original = await evaluate<boolean>(accepted);
  await evaluate(accepted + " = " + String(!original));
  await click('[data-authorization-reload]');
  await waitFor(`document.querySelector('${ruleForm} [name=requires_person]')?.checked===${original}`);
  assert.equal(await evaluate(accepted), original);
  assert.equal(boardSnapshot(browser.store, DEMO_PROJECT_ID).cursor, beforeRules);
  await command("Network.setBlockedURLs", { urls: [origin + rulePath] }, sessionId);
  await click(ruleForm + ' [name=requires_person]');
  await waitFor(`!document.querySelector('[data-authorization-rule-error]').hidden && !document.querySelector('${ruleForm} [name=requires_person]').disabled`);
  assert.equal(await evaluate(accepted), !original);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await evaluate(`document.querySelector('${ruleForm}').requestSubmit()`);
  await waitFor("!document.querySelector('[data-authorization-rule-status]').hidden");
  assert.equal(await evaluate(accepted), !original);
  await reloadPage();
  if (!await evaluate("!!document.querySelector('[data-authorization-settings]')")) {
    await navigate(() => command("Page.navigate", { url: origin + prefix + "/settings/rules" }, sessionId));
  }
  await waitFor(`!!document.querySelector('${ruleForm}') && !document.querySelector('[data-authorization-rules-section]')?.hidden`, 15_000);
  assert.equal(await evaluate(accepted), !original);
});

type SettingsBrowser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
interface SettingsSurface {
  frameId: string;
  evaluate<T = unknown>(expression: string): Promise<T>;
  waitFor(expression: string): Promise<void>;
  click(selector: string): Promise<void>;
}

/** RAC-2849: complete same-origin HTTP documents execute their own scripts; B uses the actual shell. */
async function settingsSurface(b: SettingsBrowser, path: string, embedded: boolean): Promise<SettingsSurface> {
  if (embedded) {
    // Use the actual directory control: a top-level redirect intentionally drops the global page's project query.
    if (!await b.evaluate("!!document.querySelector('[data-tab-workspace]')")) await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
    if (await b.evaluate("!!document.querySelector('[data-tab-workspace]').dataset.exclusive")) await b.click("[data-cover-close]");
    if (new URL(path, b.origin).pathname.startsWith("/projects/")) {
      await b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, b.sessionId));
    } else {
      await b.click("[data-directory-open=settings]");
      const row = `[data-directory-panel=settings] [data-settings-section="${new URL(path, b.origin).pathname.split("/").pop()}"]`;
      await b.waitFor(`!!document.querySelector(${JSON.stringify(row)})`); await b.click(row);
    }
    assert.equal(await b.evaluate("!!document.querySelector('[data-tab-workspace]')"), true);
    const tree = await b.command<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree", {}, b.sessionId);
    return { frameId: tree.frameTree.frame.id, evaluate: b.evaluate, waitFor: b.waitFor, click: b.click };
  }
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
  await b.evaluate(`new Promise((resolve,reject)=>{const f=document.createElement('iframe');f.id='t393-setting-frame';f.style.cssText='position:fixed;inset:0;width:100%;height:100%;z-index:9999;background:white';f.onload=()=>resolve(true);f.onerror=reject;f.src=${JSON.stringify(path)};document.body.append(f)})`);
  const tree = await b.command<{ frameTree: { childFrames: { frame: { id: string; url: string } }[] } }>("Page.getFrameTree", {}, b.sessionId);
  const frameId = tree.frameTree.childFrames.find(item => item.frame.url === b.origin + path)?.frame.id;
  assert.ok(frameId, "the loaded HTTP frame has the exact address");
  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const { executionContextId } = await b.command<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId, worldName: "T393 DOM inspection" }, b.sessionId);
    const result = await b.command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate", { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true }, b.sessionId);
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails)); return result.result.value;
  };
  assert.deepEqual(await evaluate("({origin:location.origin,path:location.pathname,search:location.search,settings:document.body.classList.contains('settings-page'),workbench:!!document.querySelector('[data-tab-workspace]')})"),
    { origin: b.origin, path: new URL(path, b.origin).pathname, search: new URL(path, b.origin).search, settings: true, workbench: false });
  const waitFor = async (expression: string) => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try { if (await evaluate<boolean>(expression)) return; }
      catch (error) { if (!/Cannot find context|Execution context was destroyed/u.test(String(error))) throw error; }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail("Child document condition timed out: " + expression);
  };
  const click = async (selector: string) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center',behavior:'instant'})`);
    await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    const point = await b.evaluate<{ x: number; y: number; hit: boolean }>(`(()=>{const f=document.getElementById('t393-setting-frame'),d=f.contentDocument,n=d.querySelector(${JSON.stringify(selector)}),r=n.getBoundingClientRect(),p=f.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return {x:p.x+x,y:p.y+y,hit:!!r.width&&!!r.height&&n.contains(d.elementFromPoint(x,y))}})()`);
    assert.equal(point.hit, true, "the actual child control is visible and hit-testable: " + selector);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await b.command("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) }, b.sessionId);
  };
  return { frameId, evaluate, waitFor, click };
}

async function settingsTraffic(b: SettingsBrowser) {
  const requests: { url: string; method: string; frame: string }[] = [], errors: string[] = [];
  const responses: { url: string; status: number; frame: string }[] = [];
  const offRequest = b.on("Network.requestWillBeSent", event => {
    const request = event.request as { url: string; method: string };
    requests.push({ method: request.method, url: new URL(request.url).pathname, frame: String(event.frameId ?? "") });
  });
  const offResponse = b.on("Network.responseReceived", event => {
    const response = event.response as { url: string; status: number };
    responses.push({ url: response.url, status: response.status, frame: String(event.frameId ?? "") });
  });
  const offError = b.on("Runtime.exceptionThrown", event => errors.push(JSON.stringify(event.exceptionDetails)));
  await b.command("Network.enable", {}, b.sessionId); await b.command("Runtime.enable", {}, b.sessionId);
  return { requests, responses, errors, close: () => { offRequest(); offResponse(); offError(); }, posts: (url: string, frame: string) => requests.filter(item => item.method === "POST" && item.url === url && item.frame === frame) };
}

async function settingsShot(b: SettingsBrowser, name: string) {
  const directory = join(REVIEW_EVIDENCE, "pg070-current"); await mkdir(directory, { recursive: true });
  const shot = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
  await writeFile(join(directory, name + ".png"), Buffer.from(shot.data, "base64"));
}

async function fillSettings(surface: SettingsSurface, selector: string, value: string) {
  await surface.evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));})()`);
}

for (const mode of ["A", "B"] as const) test(`RAC-2848 RAC-2849 FSS-35 ${mode}: real Coding and Shelf settings save once and survive reopening`, { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded"); if (!b) return;
  const traffic = await settingsTraffic(b); t.after(traffic.close); await b.setViewport(1440, 1000);
  const workspace = join(b.homeDirectory, "mcp-workspace"); await mkdir(workspace, { recursive: true });
  const directories = "/projects/" + b.projectId + "/api/project-settings/directories";
  const { revision } = await b.web.get<{ revision: string }>(directories);
  await b.web.post(directories, { change: "add", input: { workspace_path: workspace, expected_revision: revision } });
  const prefix = "/projects/" + b.projectId, api = prefix + "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const ownerFrame = mode === "A" ? "#t393-setting-frame" : undefined;
  const codingFrame = await pluginFrameBrowser(t, b, "coding:settings", ownerFrame);
  const shelfFrame = await pluginFrameBrowser(t, b, "shelf:settings", ownerFrame);
  let surface = await settingsSurface(b, "/settings/coding-settings?project=" + b.projectId, mode === "B");
  if (mode === "A") assert.ok(traffic.responses.some(item => item.frame === surface.frameId && item.status === 200 && item.url === b.origin + "/settings/coding-settings?project=" + b.projectId));
  await codingFrame.clientReady(15_000);
  // The MCP form has read the project's folders (the method library that was here is gone with the Runtime library, SKC-11).
  await codingFrame.waitFor("document.querySelector('[data-mcp-config] [name=workspace]')?.options.length>1", 15_000);
  assert.equal(await codingFrame.evaluate("document.querySelector('[data-coding-settings]').querySelectorAll(':scope > style').length"), 1);
  const fillIn = async (frame: typeof codingFrame, selector: string, value: string) => {
    await frame.evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  };
  await fillIn(codingFrame, "[data-mcp-config] [name=transport]", "stdio");
  await fillIn(codingFrame, "[data-mcp-config] [name=label]", "PG070 saved server " + mode);
  await fillIn(codingFrame, "[data-mcp-config] [name=executable]", "/bin/cat"); await fillIn(codingFrame, "[data-mcp-config] [name=argv]", "[]");
  await codingFrame.evaluate("document.querySelector('[data-mcp-config] [name=enabled]').checked=false");
  if (mode === "B") {
    // FSS-35: choosing a language reloads the page, so with a typed draft it asks first; declining keeps the page and the draft.
    await codingFrame.evaluate("window.mcpDraftInput = document.querySelector('[data-mcp-config] [name=label]'); mcpDraftInput.focus();", undefined, "person");
    await b.evaluate(`(() => {
      window.asked = []; window.pageConfirmAnswer = title => { asked.push(title); return false; };
      ${pageConfirmAnswerer}
      const link = document.createElement('a'); link.dataset.uiLanguage = 'en'; link.href = '/locale?lang=en'; document.body.append(link); link.click(); link.remove(); })()`);
    await b.waitFor("window.asked.length === 1 && !globalThis.molisWorkAccountTransition?.preparing");
    assert.deepEqual([await b.evaluate("document.documentElement.dataset.uiLanguageTag"), await codingFrame.evaluate("mcpDraftInput.value")], ["zh", "PG070 saved server B"]);
    assert.equal(traffic.posts(api + "/mcp", surface.frameId).length, 0, "choosing a language does not submit the draft");
  }
  await codingFrame.click("[data-mcp-config] [type=submit]");
  const saved = "MCP 配置已保存，还没有连接；展开服务即可连接。";
  await codingFrame.waitFor(`document.querySelector('[data-mcp-status]')?.textContent === ${JSON.stringify(saved)}`, 15_000);
  assert.equal(traffic.posts(api + "/mcp", surface.frameId).length, 1);
  const state = await b.web.get<{ mcp: { label: string; enabled: boolean }[] }>(api + "/state");
  assert.equal(state.mcp.filter(item => item.label === "PG070 saved server " + mode && !item.enabled).length, 1);
  await settingsShot(b, mode + "-coding");
  surface = await settingsSurface(b, "/settings/coding-settings?project=" + b.projectId, mode === "B");
  await codingFrame.clientReady(15_000);
  await codingFrame.waitFor("document.querySelector('[data-mcp-servers]')?.textContent.includes('PG070 saved server')", 15_000);
  assert.equal(await codingFrame.evaluate("document.querySelector('[data-coding-settings]').querySelectorAll(':scope > style').length"), 1);
  const defaults = defaultShelfHotKeys().toggle;
  const prefs = "/api/platform/shelf/preferences/", key = "shelf.hotkeys";
  const { values: [initial] } = await b.web.post<{ values: {revision: string; value: ReturnType<typeof defaultShelfHotKeys>}[] }>(prefs + "read", { keys: [key] });
  await b.web.post(prefs + "write", { key, layer: "personal", expected_revision: initial!.revision, request_id: "seed-shortcuts",
    change: { set: { ...initial!.value, toggle: { ...defaults, key_code: defaults.key_code === 122 ? 120 : 122 } } } });
  surface = await settingsSurface(b, "/settings/shelf?project=" + b.projectId, mode === "B");
  await shelfFrame.clientReady(15_000);
  const shelfApi = "/api/platform/shelf/settings";
  assert.equal(await shelfFrame.evaluate("typeof globalThis.__TAURI__?.core?.invoke"), "undefined", "the fixture cannot change desktop hotkeys");
  const reset = '[data-shelf-hotkey-slot="toggle"] [data-shelf-hotkey-reset]';
  await shelfFrame.waitFor(`document.querySelector(${JSON.stringify(reset)})?.hidden===false`, 15_000);
  await shelfFrame.click(reset); await shelfFrame.waitFor(`document.querySelector(${JSON.stringify(reset)})?.hidden===true`, 15_000);
  assert.equal(traffic.posts(shelfApi.replace(/settings$/, "preferences/write"), surface.frameId).length, 1);
  assert.equal(traffic.posts(shelfApi, surface.frameId).length, 0, "the settings page used the same owner action as a scene");
  const shelf = await b.web.get<{ hotkeys: { toggle: typeof defaults } }>(shelfApi);
  assert.deepEqual(shelf.hotkeys.toggle, defaults);
  await settingsShot(b, mode + "-shelf");
  surface = await settingsSurface(b, "/settings/shelf?project=" + b.projectId, mode === "B");
  await shelfFrame.clientReady(15_000);
  await shelfFrame.waitFor(`document.querySelector(${JSON.stringify(reset)})?.hidden===true`, 15_000);
  assert.equal(await shelfFrame.evaluate("Number(document.querySelector('[data-shelf-hotkey-slot=toggle] [data-shelf-hotkey-record]').dataset.keyCode)"), defaults.key_code);
  assert.deepEqual(traffic.errors, []);
  await writeFile(join(REVIEW_EVIDENCE, "pg070-current", mode + "-traffic.json"), JSON.stringify(traffic.requests, null, 2));
});

for (const mode of ["B", "C"] as const) test(`RAC-2849 ${mode}: platform project rules save once; absent Coding and Shelf cause no new writes`, { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, true); if (!b) return;
  const traffic = await settingsTraffic(b); t.after(traffic.close); await b.setViewport(1440, 1000);
  const path = `/settings/authorizations?view=project-rules&project=${encodeURIComponent(b.projectId!)}`;
  const surface = await settingsSurface(b, path, mode === "B");
  if (mode === "C") assert.ok(traffic.responses.some(item => item.frame === surface.frameId && item.status === 200 && item.url === b.origin + path));
  if (mode === "B") {
    await surface.waitFor("!!document.querySelector('[data-work-surface=settings] [data-authorization-settings]')");
    await fillSettings(surface, '[data-authorization-project]', b.projectId!);
  }
  const form = "[data-authorization-rule-form]", checkbox = `document.querySelector('${form} [name=requires_person]')`;
  await surface.waitFor(`!!${checkbox} && !document.querySelector('[data-authorization-rules-section]')?.hidden`);
  assert.equal(await surface.evaluate("!!document.querySelector('[data-coding-method-library],[data-coding-mcp-settings],[data-shelf-settings]')"), false);
  const current = await surface.evaluate<boolean>(checkbox + ".checked");
  await surface.click(form + " [name=requires_person]");
  await surface.waitFor("!document.querySelector('[data-authorization-rule-status]')?.hidden");
  await surface.waitFor(`${checkbox}?.checked===${!current}`);
  const api = "/api/settings/authorizations/project-rules";
  assert.equal(traffic.posts(api, surface.frameId).length, 1, "one intent reaches the registered rules client once");
  const after = await projectRulesPage(b, b.projectId!).read();
  assert.ok(after.rules.some(rule => rule.scope.kind === "project_default" && rule.state === "active" && rule.requires_person === !current));
  assert.equal(traffic.requests.filter(item => item.method === "POST" && /\/api\/plugins\/(?:4195638c-0ef3-4d89-9f95-e97baad5e8c8|system\.shelf)\//u.test(item.url)).length, 0);
  assert.deepEqual(traffic.errors, []);
  await settingsShot(b, mode + "-goals-rules");
  await writeFile(join(REVIEW_EVIDENCE, "pg070-current", mode + "-rules-traffic.json"), JSON.stringify({ requests: traffic.requests, existingShelfGets: traffic.requests.filter(item => item.method === "GET" && item.url.endsWith("/system.shelf/settings")) }, null, 2));
});

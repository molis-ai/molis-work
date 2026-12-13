import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_PROJECT_ID, molisWorkHostProjectReference, openProjectVersionStores, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { codeBundle, NOTES_CLIENT, packageAuthor, withStage } from "./fixtures/code-package.js";
import { sandboxTimeout, person, ref } from "./fixtures/home-sandbox.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { boardSnapshot, GoalProjectApplication, seedBoard } from "./fixtures/goal-application.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("BL-912 U1 opening an installed package draws its stage icon on the tab", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, localHost, databasePath, origin, navigate, command, sessionId, waitFor, evaluate } = browser;
  assert.ok(projectId && localHost);
  const bundle = codeBundle(packageAuthor(), (files, manifest) => {
    withStage(files, manifest);
    files[PLUGIN_PACKAGE_FILES.client] = NOTES_CLIENT;
    const stage = manifest.ui.views![0]!;
    return { ...manifest, ui: { ...manifest.ui, views: [
      { view_id: "shelves", slot: "navigator", title: "Shelves", contribution_id: manifest.ui.contributions[0], icon: "status-done" },
      { ...stage, icon: "book" },
    ] } };
  });
  const client = localHost.actionClient(molisWorkHostProjectReference({ databasePath, projectId }));
  const caller = person(projectId);
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const id = bundle.payload.manifest.plugin_uuid;
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}` }, sessionId));
  const tab = `document.querySelector('[data-tab-kind="plugin"][data-plugin="${id}"] .tab-item-trigger')`;
  await waitFor(tab);
  assert.equal(await evaluate(`${tab}.querySelector('.tab-item-icon use')?.getAttribute('href')`), "#icon-book");
});

test("EGCD-01 EGCD-02 EGCD-03 empty Goals offers creation on entry, stays closed on dismissal and respects saved Goals", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { chrome, projectPlugins: ["goals"] });
  if (!browser) return;
  const { click, command, goals, navigate, origin, projectId, sessionId, store, waitFor } = browser;
  assert.ok(projectId);
  assert.deepEqual(boardSnapshot(store, projectId).goals, []);
  await browser.setViewport(1440, 960);
  const home = "document.body.dataset.desktopSurface === 'home'";
  const goHome = async () => {
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
    await waitFor(home);
  };
  const enter = async () => {
    const goalSurface = builtinPluginUuid("goals");
    await click('[data-plugin-strip] [data-work-surface-open="' + goalSurface + '"]');
    await waitFor("document.body.dataset.desktopSurface === " + JSON.stringify(goalSurface));
    await goals.clientReady();
  };
  const dialog = "document.querySelector('[data-create-dialog]')";
  const focused = `${dialog}?.open && document.activeElement === ${dialog}.querySelector('[name=title]')`;
  const dismiss = async () => {
    await goals.click("[data-create-dialog] [data-close-create]");
    await goals.waitFor(`${dialog}?.open === false`);
  };
  await goHome();
  await enter();
  await goals.waitFor(focused);
  await dismiss();
  await goals.click('[data-board-view-tab="list"]');
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'list'");
  assert.equal(await goals.evaluate(`${dialog}.open`), false, "changing views stays on Goals without reopening creation");
  await click('[data-plugin-strip] [data-plugin-id="home"]');
  await waitFor(home);
  await enter();
  await goals.waitFor(focused);
  await dismiss();
  await click('[data-plugin-strip] [data-plugin-id="home"]');
  await waitFor(home);

  // Write through the partitioned Goals library and enter with a fresh frame.
  const existing = new GoalProjectApplication(store).goalEvents.createIntent({
    project_id: projectId, actor_id: "browser-test", actor_kind: "user", title: "已经有一条",
    outcome: "核对列表已有内容", idempotency_key: "empty-goal-create-existing",
  }).goal;
  await goHome();
  await enter();
  await goals.waitFor(`document.querySelector('[data-tree-item][data-goal-id="${existing.goal_id}"]')?.textContent.includes("已经有一条")`);
  assert.equal(await goals.evaluate(`${dialog}.open`), false, "a saved Goal suppresses automatic creation");
  assert.deepEqual(boardSnapshot(store, projectId).goals.map(goal => goal.goal_id), [existing.goal_id]);
});

test("the workbench directory separator changes the pane width and accessible value together", { timeout: 60_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { chrome });
  if (!b) return;
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  await b.waitFor("document.body.dataset.desktopSurface === 'home'");
  // The shell owns the Settings directory. Goals now draws its tree inside its own frame.
  await b.click('[data-directory-open="settings"]');
  const separator = "document.querySelector('[data-tree-resizer][role=separator]')";
  const paneWidth = "Math.round(document.querySelector('#shell-directory-pane').getBoundingClientRect().width)";
  await b.waitFor(`${separator}?.checkVisibility() && ${paneWidth} >= 200`);
  await b.evaluate(`${separator}.focus()`);
  await b.waitFor(`document.activeElement === ${separator}`);
  const initial = await b.evaluate<number>(paneWidth);
  for (const [key, wanted] of [["ArrowRight", initial + 16], ["ArrowLeft", initial]] as const) {
    for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key, code: key }, b.sessionId);
    await b.waitFor(`${paneWidth} === ${wanted}`);
    assert.equal(await b.evaluate(`${separator}.getAttribute('aria-valuenow')`), String(wanted));
  }
});

test("Project navigation preserves the fixed Goal workspace and camera without writing Goal facts", { timeout: 60_000 }, async (t) => {
  const browser = await openGoalBrowser(t, undefined, undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, store, before, goals } = browser;
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "window.__uiErrors=[];addEventListener('error',e=>window.__uiErrors.push(e.message));addEventListener('unhandledrejection',e=>window.__uiErrors.push(String(e.reason)));" }, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home'");
  assert.equal(await evaluate("document.querySelector('[data-work-surface=home]').hidden"), false);
  assert.equal(await evaluate(`document.querySelector('[data-work-surface="${builtinPluginUuid("goals")}"]').hidden`), true);
  assert.deepEqual(await evaluate("window.__uiErrors"), []);
  assert.equal(await evaluate("document.querySelector('#shell-directory-pane').dataset.desktopDirectory"), "root");
  const homeRail = await evaluate<Record<string, string>>(`(() => {
    const out = {};
    for (const node of document.querySelectorAll('.plugin-rail-items [data-plugin-id], [data-global-menu] [data-plugin-id]')) {
      const svg = node.querySelector('svg');
      out[node.dataset.workSurfaceOpen] = svg ? getComputedStyle(svg).color : '';
    }
    return out;
  })()`);
  const goalsColor = homeRail[builtinPluginUuid("goals")], feedColor = homeRail[builtinPluginUuid("feed")], inboxColor = homeRail[builtinPluginUuid("inbox")];
  assert.ok(goalsColor && feedColor && inboxColor && homeRail.market, "demo rail has work plugins and market: " + JSON.stringify(homeRail));
  // Colour says selection, not identity: the current entry reads darker, every idle glyph shares one neutral.
  assert.notEqual(goalsColor, homeRail.home, "the current entry reads darker than the rest");
  assert.equal(goalsColor, feedColor, "idle glyphs stay neutral; position and name say which tool it is");
  assert.equal(feedColor, inboxColor);
  assert.equal(goalsColor, homeRail.market);
  await click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]`);
  await waitFor(`document.querySelector('[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]').getAttribute('aria-current') === 'page'`);
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'");
  await goals.click("[data-board-view-tab=canvas]");
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'canvas'");
  await goals.waitFor("document.querySelector('[data-graph-node][data-goal-id] [data-graph-open]')");
  const camera = await goals.evaluate("document.querySelector('[data-graph-stage]').getAttribute('style')");
  const goalId = await goals.evaluate<string>(`(() => {
    const visible = [...document.querySelectorAll('[data-graph-node][data-goal-id]')].find((node) => {
      const rect = node.getBoundingClientRect();
      return node.querySelector('[data-graph-open]') && rect.width > 8 && rect.height > 8
        && rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
    });
    const node = visible || document.querySelector('[data-graph-node].is-selected') || document.querySelector('[data-graph-node][data-goal-id]');
    node.querySelector('[data-graph-open]').click();
    return node.dataset.goalId;
  })()`);
  await goals.waitFor("document.querySelector('[data-goal-node-workspace]')?.dataset.expandedGoal === " + JSON.stringify(goalId));
  await click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("feed")}"]`);
  await waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("feed")}' && document.querySelector('[data-work-surface="${builtinPluginUuid("feed")}"]:not([hidden])')`);
  await click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]`);
  await waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("goals")}'`);
  await goals.waitFor("document.querySelector('[data-goal-node-workspace]')?.dataset.expandedGoal === " + JSON.stringify(goalId) + " && document.querySelector('[data-goal-node-workspace]')?.hidden === false");
  assert.equal(await evaluate("document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty')"), true);
  assert.equal(await evaluate("document.querySelector('#shell-directory-pane').dataset.desktopDirectory"), "root");
  assert.equal(await evaluate("document.querySelector('[data-plugin-heading]').hidden"), false);
  assert.equal(await evaluate("document.querySelector('#shell-directory-pane').dataset.desktopDirectory"), "root");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-node-workspace]').hidden"), false);
  await goals.click('[data-goal-collapse]');
  assert.equal(await goals.evaluate("document.querySelector('[data-graph-stage]').getAttribute('style')"), camera);
  assert.deepEqual(boardSnapshot(store, DEMO_PROJECT_ID).goals, before.goals);
  assert.equal(boardSnapshot(store, DEMO_PROJECT_ID).cursor, before.cursor, "navigation must not append Goal events");
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]`);
  await waitFor("!document.querySelector('[data-workspace]').classList.contains('is-directory-drawer-open') && document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty')");
  await goals.evaluate("document.querySelector('[data-board-view-tab=list]')?.click()");
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'list'");
  await goals.click('[data-select-goal="' + goalId + '"]');
  await waitFor("!document.querySelector('[data-workspace]').classList.contains('is-directory-drawer-open')");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  assert.deepEqual(await evaluate("window.__uiErrors"), []);
});

test("Bundled market adds to the selected project and Artifact versions stay in the current workbench", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { store, projectId, command, sessionId, evaluate, waitFor, navigate, click, origin } = browser;
  const inbox = await pluginFrameBrowser(t, browser, builtinPluginUuid("inbox")), feed = await pluginFrameBrowser(t, browser, builtinPluginUuid("feed"));
  const app = openProjectVersionStores(store);
  installProducers(store.db, { plugin_id: "44ae035b-b4ac-4d0d-9e1f-54cb341b930f", artifact_types: ["example.note"] });
  const [original] = [1, 2].map(version => app.artifacts.commands.registerVersion({ ...pinnedArtifact(version === 1 ? "Original result" : "Revised result", { kind: "item", id: "review-note" }, String(version)),
    project_id: projectId!, actor_id: "fixture", artifact_id: "review-note", version,
    artifact_type_id: "example.note", schema_version: 1,
    producer: { plugin_id: "44ae035b-b4ac-4d0d-9e1f-54cb341b930f", binding_signature: "fixture" },
    content: { kind: "inline", payload: { text: version === 1 ? "Original result" : "Revised result" } }, metadata: {},
  }).artifact);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  const prefix = "/projects/" + projectId;
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/" }, sessionId));
  assert.equal(await evaluate("Boolean(document.querySelector('[data-plugin-strip] [data-plugin-id=artifacts]'))"), true, "the platform Artifact entry is present without Plugin membership");
  // The market is yours everywhere, so it is a button at the head of the switcher rather than among this project's plugins.
  assert.equal(await evaluate("Boolean(document.querySelector('.plugin-rail-items [data-plugin-id=market]'))"), false);
  assert.equal(await evaluate("document.querySelector('.plugin-picker-extend[data-global-menu] [data-work-surface-open=market]')?.dataset.pluginId"), "market");
  const railColors = await evaluate<{ current: string; idle: string; market: string; idleId: string }>(`(() => {
    const items = [...document.querySelectorAll('.plugin-rail-items [data-plugin-id]')].map((node) => ({
      id: node.dataset.workSurfaceOpen,
      current: node.getAttribute('aria-current') === 'page',
      color: getComputedStyle(node.querySelector('svg')).color,
    }));
    const current = items.find((item) => item.current);
    const idle = items.find((item) => !item.current);
    const marketNode = document.querySelector('[data-global-menu] [data-plugin-id=market] svg');
    return { current: current?.color || '', idle: idle?.color || '', idleId: idle?.id || '', market: marketNode ? getComputedStyle(marketNode).color : '' };
  })()`);
  assert.ok(railColors.idle && railColors.current && railColors.market, "rail has current, idle and market icons: " + JSON.stringify(railColors));
  assert.notEqual(railColors.idle, railColors.current, "idle " + railColors.idleId + " keeps a different identity colour from the current plugin");
  assert.equal(railColors.idle, railColors.market, "idle tools and the market share one neutral glyph colour");
  const otherId = await evaluate<string>(`(async()=>{const r=await fetch('/api/settings/projects',{method:'POST',headers:globalThis.molisWorkControlHeaders(),body:JSON.stringify({display_name:'另一个项目',user_confirmed:true})});if(!r.ok)throw new Error(await r.text());return (await r.json()).project.project_id;})()`);
  await click('[data-work-surface-open="market"]');
  await waitFor("!document.querySelector('[data-market-project]').disabled");
  await evaluate(`(()=>{const s=document.querySelector('[data-market-project]');s.value=${JSON.stringify(otherId)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await click(`[data-market-add="${builtinPluginUuid("feed")}"]`);
  await waitFor(`document.querySelector('[data-market-add="${builtinPluginUuid("feed")}"]').textContent === '移除'`);
  assert.equal(await evaluate(`document.querySelector('[data-market-add="${builtinPluginUuid("inbox")}"]').textContent`), "移除");
  const list = await evaluate<{ project_id: string; plugins: string[] }[]>("fetch('/api/settings/project-plugins').then(r=>r.json()).then(r=>r.projects)");
  assert.deepEqual(list.find(item => item.project_id === projectId)!.plugins, [builtinPluginUuid("schedule")]);
  assert.deepEqual(list.find(item => item.project_id === otherId)!.plugins, ["feed", "inbox", "schedule"].map(builtinPluginUuid));
  await evaluate(`(()=>{const s=document.querySelector('[data-market-project]');s.value=${JSON.stringify(projectId)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  // This project: the page changes in place (the switcher's entry wakes, nothing is loaded again).
  await evaluate("window.__stayedOnPage = true");
  assert.equal(await evaluate("document.querySelector('[data-market-add=artifacts]')"), null, "the platform is not a market Plugin");
  const membership = async (project_id: string) => (await browser.web.get<{ projects: { project_id: string; plugins: string[] }[] }>("/api/settings/project-plugins")).projects.find(row => row.project_id === project_id)!.plugins;
  for (const project_id of [projectId!, otherId]) {
    const before = await membership(project_id);
    assert.equal(before.includes("artifacts"), false);
    for (const operation of ["post", "delete"] as const) {
      await assert.rejects(browser.web[operation](`/api/settings/projects/${project_id}/plugins`, { plugin_id: "artifacts", expected_revision: await projectPluginRevision(browser.web, project_id) }),
        (error: unknown) => error instanceof Error && "code" in error && error.code === "actions.input_invalid");
    }
    assert.deepEqual(await membership(project_id), before, "rejected platform membership operations do not change members");
  }
  await click(`[data-market-add="${builtinPluginUuid("git")}"]`);
  await waitFor(`document.querySelector('[data-market-add="${builtinPluginUuid("git")}"]').dataset.marketMembership === 'added' && !document.querySelector('[data-plugin-tile="${builtinPluginUuid("git")}"]').classList.contains('is-available')`);
  assert.equal(await evaluate("window.__stayedOnPage === true"), true, "adding to this project does not load the page again");
  const afterAdd = await evaluate<{ project_id: string; plugins: string[] }[]>("fetch('/api/settings/project-plugins').then(r=>r.json()).then(r=>r.projects)");
  assert.equal(afterAdd.find(item => item.project_id === projectId)!.plugins.includes(builtinPluginUuid("git")), true);
  assert.equal(afterAdd.find(item => item.project_id === otherId)!.plugins.includes(builtinPluginUuid("git")), false, "only the selected project gains Git");
  await waitFor("document.body.dataset.desktopSurface === 'market' && !document.querySelector('[data-market-project]').disabled");
  await evaluate("(()=>{let q=document.querySelector('[data-market-search]');q.value='Git';q.dispatchEvent(new Event('input',{bubbles:true}));})()");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-market-plugin]:not([hidden])')].map(x=>x.dataset.marketPlugin)"), [builtinPluginUuid("git")]);
  await click('[data-plugin-strip] [data-plugin-id="artifacts"]');
  await waitFor("document.querySelector('[data-artifact-directory] .artifact-version-list')");
  await evaluate("window.__workbenchInstance=document.querySelector('[data-workspace]')");
  await click(`[data-artifact-directory] a[href$="/artifacts/versions/${original!.version_uuid}"]`);
  await waitFor("document.body.dataset.desktopSurface === 'artifacts' && /Original result/.test(document.querySelector('[data-artifact-detail] h1')?.textContent || '')");
  assert.equal(await evaluate("window.__workbenchInstance===document.querySelector('[data-workspace]')"), true);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + otherId + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home'");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-plugin-strip] [data-plugin-id=artifacts]'))"), true, "the platform Artifact entry is present without Plugin membership");
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("feed")}"]'))`));
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("inbox")}"]'))`));
  await click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("inbox")}"]`);
  await waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("inbox")}' && document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty')`);
  await inbox.waitFor("document.querySelector('[data-inbox-stage-shell]')");
  assert.match(await inbox.evaluate<string>("document.querySelector('[data-inbox-stage-group-empty]')?.textContent || document.querySelector('[data-inbox-detail-empty]')?.textContent || ''"), /现在没有需要你介入的事项/);
  assert.equal(await evaluate("document.querySelector('[data-feed-views]')"), null);
  await click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("feed")}"]`);
  await waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("feed")}'`);
  await feed.waitFor("document.querySelector('[data-feed-stage-directory]') && document.querySelector('[data-feed-list]')");
  assert.equal(await feed.evaluate("document.querySelector('[data-feed-views]')"), null);
  assert.equal(await evaluate("document.querySelector('#shell-directory-pane')?.dataset.desktopDirectory"), "root");
  assert.ok(await feed.evaluate("Boolean(document.querySelector('[data-feed-add-toggle]'))"));
  assert.equal(await evaluate("document.querySelector('#shell-directory-pane [data-feed-task=all]')"), null);
  assert.equal(await evaluate("document.querySelector('#shell-directory-pane [data-feed-list]')"), null);
});

test("Project entry lands at home, while refresh preserves work and Goal links remain direct", { timeout: 60_000 }, async (t) => {
  const browser = await openGoalBrowser(t, undefined, undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, reloadPage, origin, goals } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home'");
  await click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]`);
  // RAC-1934: Goals opens on the surface named by its id, as every plugin does (T-114).
  await waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("goals")}'`);
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'");
  await goals.evaluate("document.querySelector('[data-goal-collapse]')?.click(); document.querySelector('[data-board-view-tab=canvas]')?.click()");
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'canvas' && document.querySelector('[data-goal-node-workspace]')?.hidden !== false");
  await goals.waitFor("document.querySelector('[data-graph-node][data-goal-id] [data-graph-open]')");
  const goalId = await goals.evaluate<string>(`(() => {
    const visible = [...document.querySelectorAll('[data-graph-node][data-goal-id]')].find((node) => {
      const rect = node.getBoundingClientRect();
      return node.querySelector('[data-graph-open]') && rect.width > 8 && rect.height > 8
        && rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
    });
    const node = visible || document.querySelector('[data-graph-node].is-selected') || document.querySelector('[data-graph-node][data-goal-id]');
    node.querySelector('[data-graph-open]').click();
    return node.dataset.goalId;
  })()`);
  await goals.waitFor("!document.querySelector('[data-goal-node-workspace]').hidden");
  await waitFor(`document.querySelector('[data-work-surface="${builtinPluginUuid("goals")}"]')?.dataset.expanded === 'true' && Object.values(sessionStorage).some(v => v.includes('"workspaceMode":"focus"'))`);
  await reloadPage();
  await waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("goals")}'`);
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-node-workspace]')?.hidden === false");
  const linkedGoal = goalId === "CORE" ? "WEB" : "CORE";
  await navigate(() => command("Page.navigate", { url: origin + "/goals/" + encodeURIComponent(linkedGoal) }, sessionId));
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === " + JSON.stringify(linkedGoal) + " && document.querySelector('[data-goal-frame-surface]')?.hidden === false");
  assert.equal(await evaluate("location.pathname"), "/goals/" + linkedGoal);
  await click('[data-plugin-strip] [data-plugin-id="home"]');
  assert.equal(await evaluate("document.body.dataset.desktopSurface"), "home");
});

test("RAC-1313 RAC-1314 a market change to another project says what came or went with it, and what did not come", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { projectId, command, sessionId, evaluate, waitFor, navigate, click, origin } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home'");
  const status = () => evaluate<string>("document.querySelector('[data-market-status]').textContent || ''");
  const selectProject = (id: string) => evaluate(`(()=>{const s=document.querySelector('[data-market-project]');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const other = await evaluate<string>(`(async()=>{const r=await fetch('/api/settings/projects',{method:'POST',headers:globalThis.molisWorkControlHeaders(),body:JSON.stringify({display_name:'另一个项目',user_confirmed:true})});if(!r.ok)throw new Error(await r.text());return (await r.json()).project.project_id;})()`);
  await click('[data-work-surface-open="market"]');
  await waitFor("!document.querySelector('[data-market-project]').disabled");
  await selectProject(other);
  await waitFor(`Boolean(document.querySelector('[data-market-plugin="${builtinPluginUuid("feed")}"] [data-market-add]')) && !document.querySelector('[data-market-plugin="${builtinPluginUuid("feed")}"] [data-market-add]').disabled`, 10_000);
  // RAC-1313: adding Feed to another project says Inbox came with it.
  await click(`[data-market-plugin="${builtinPluginUuid("feed")}"] [data-market-add]`);
  await waitFor(`document.querySelector('[data-market-plugin="${builtinPluginUuid("feed")}"] [data-market-add]').dataset.marketMembership === 'added'`, 10_000);
  assert.match(await status(), /^已添加到 另一个项目；同时添加了：Inbox$/);
  // RAC-1313: removing Inbox from it takes Feed with it.
  await click(`[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]`);
  await waitFor(`document.querySelector('[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]').dataset.marketMembership === 'available'`, 10_000);
  assert.match(await status(), /^已移除自 另一个项目；同时移除了：Feed$/);
  // RAC-1314: adding Inbox to that project (no Feed now) says Feed does not come with it.
  await click(`[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]`);
  await waitFor(`document.querySelector('[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]').dataset.marketMembership === 'added'`, 10_000);
  assert.match(await status(), /^已添加到 另一个项目；依赖它的插件不会一并添加：Feed$/);
  // RAC-1314: once Feed is in it too, the Inbox card is a removal and says nothing about a plugin not coming with it.
  await click(`[data-market-plugin="${builtinPluginUuid("feed")}"] [data-market-add]`);
  await waitFor(`document.querySelector('[data-market-plugin="${builtinPluginUuid("feed")}"] [data-market-add]').dataset.marketMembership === 'added'`, 10_000);
  assert.doesNotMatch(await evaluate<string>(`document.querySelector('[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]').getAttribute('title') || ''`), /依赖它的插件不会一并添加/);
  // RAC-1313: in this project the same two things are done in place, and the line stays the one sentence: the toast says
  // what came along, once. The current project starts with Feed and Inbox; taking Inbox out takes Feed with it.
  await selectProject(projectId!);
  await waitFor(`Boolean(document.querySelector('[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]'))`, 10_000);
  const here = await evaluate<string>("document.querySelector('[data-market-project-label]').textContent");
  const membership = () => evaluate<string[]>(`fetch('/api/settings/project-plugins').then(r=>r.json()).then(r=>r.projects.find(p=>p.project_id===${JSON.stringify(projectId)})?.plugins || [])`);
  if ((await evaluate(`document.querySelector('[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]').dataset.marketMembership`)) === "added") {
    await click(`[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]`);
    await waitFor(`document.querySelector('[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]').dataset.marketMembership === 'available'`, 10_000);
  }
  assert.deepEqual((await membership()).filter(id => ["feed", "inbox"].map(builtinPluginUuid).includes(id)), [], "neither is in this project now");
  // Every write of the status line from here on, wherever the market's own surface is redrawn: the writer the page keeps holds
  // the element it was made with, so a line written after a redraw would be invisible — record the writes themselves.
  await evaluate(`(() => {
    window.__marketStatusWrites = [];
    const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
    Object.defineProperty(Node.prototype, "textContent", {
      configurable: true,
      get() { return descriptor.get.call(this); },
      set(value) {
        if (this instanceof Element && this.hasAttribute("data-market-status")) window.__marketStatusWrites.push(String(value));
        descriptor.set.call(this, value);
      },
    });
    return true;
  })()`);
  // Adding Feed in this project brings Inbox with it: the membership shows both, the toast says so once, the line does not.
  await click(`[data-market-plugin="${builtinPluginUuid("feed")}"] [data-market-add]`);
  await waitFor(`document.querySelector('[data-market-plugin="${builtinPluginUuid("feed")}"] [data-market-add]').dataset.marketMembership === 'added'`, 10_000);
  await waitFor("(() => { const t = document.querySelector('[data-toast]'); return t && /同时添加了：Inbox/.test(t.textContent || ''); })()", 10_000);
  assert.deepEqual((await membership()).filter(id => ["feed", "inbox"].map(builtinPluginUuid).includes(id)).sort(), ["feed", "inbox"].map(builtinPluginUuid).sort(), "Inbox came along");
  const addedWrites: string[] = await evaluate("window.__marketStatusWrites");
  assert.ok(addedWrites.includes("已添加到 " + here), "the one existing sentence was written: " + JSON.stringify(addedWrites));
  assert.deepEqual(addedWrites.filter(line => /同时添加了|同时移除了|依赖它的插件不会一并添加/.test(line)), [],
    "the line never repeats what the toast says: " + JSON.stringify(addedWrites));
  // The list read again in the background does not wipe that receipt, which would move the cards twice.
  await waitFor(`document.querySelector('[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-open]') && !document.querySelector('[data-market-project]').disabled`, 10_000);
  assert.deepEqual((await evaluate<string[]>("window.__marketStatusWrites")).filter(line => !line || /正在读取/.test(line)), [], "a background read leaves the line alone");
  assert.equal(await evaluate("document.querySelector('[data-market-status]').textContent"), "已添加到 " + here);
  // Removing Inbox takes Feed with it: same rule, the other way.
  await click(`[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]`);
  await waitFor(`document.querySelector('[data-market-plugin="${builtinPluginUuid("inbox")}"] [data-market-add]').dataset.marketMembership === 'available'`, 10_000);
  await waitFor("(() => { const t = document.querySelector('[data-toast]'); return t && /同时移除了：Feed/.test(t.textContent || ''); })()", 10_000);
  assert.deepEqual((await membership()).filter(id => ["feed", "inbox"].map(builtinPluginUuid).includes(id)), [], "Feed went with Inbox");
  const removedWrites: string[] = await evaluate("window.__marketStatusWrites");
  assert.ok(removedWrites.includes("已移除自 " + here), "the one existing sentence was written: " + JSON.stringify(removedWrites));
  assert.deepEqual(removedWrites.filter(line => /同时添加了|同时移除了|依赖它的插件不会一并添加/.test(line)), [],
    "the line never repeats what the toast says: " + JSON.stringify(removedWrites));
});

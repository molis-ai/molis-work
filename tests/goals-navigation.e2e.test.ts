import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { boardSnapshot } from "./fixtures/goal-application.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

const chrome = sharedGoalChrome();

test("Goal navigation preserves history, keyboard focus, failed selection recovery and repeated selections without executing work", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, projectPlugins: ["goals"] });
  if (!browser) return;
  const { store, before, origin, projectId, sessionId, command, evaluate, waitFor, navigate, reloadPage, openGoalWork, goals } = browser;
  // T405-17B5-UI-02: the original 60s case deadline remains the limit; abort diagnostics never issue CDP work.
  const phases: Array<{ phase: string; at: number }> = [];
  const mark = (phase: string) => { phases.push({ phase, at: Date.now() }); if (phases.length > 24) phases.shift(); };
  t.after(() => { if (t.signal.aborted) t.diagnostic("T405 Goal navigation phases " + JSON.stringify({ aborted: true, phases })); });
  mark("configure browser");
  // The catalog's project owns the Goal: its pages and Runtime plugin routes are served under the project prefix.
  const prefix = `/projects/${projectId}`;
  await command("Network.enable", {}, sessionId);
  await browser.setViewport(1440, 1100);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  mark("navigate V1");
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/V1" }, sessionId));
  mark("open V1 workspace");
  await openGoalWork(); // A Goal opens on its Frame tab; this test works in its workspace view.
  const selected = (id: string) => `document.querySelector('[data-goal-view="${id}"]') && document.querySelector('[data-goal-node-workspace]')?.dataset.expandedGoal === "${id}"`;
  async function key(key: string, code: number) {
    await command("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}) }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode: code }, sessionId);
  }
  await goals.waitFor(selected("V1"));
  mark("select RELEASE");
  await goals.click('.tree-node[data-select-goal="RELEASE"]');
  await goals.waitFor(selected("RELEASE"));
  assert.deepEqual(await goals.evaluate("[...document.querySelectorAll('.tree-entry.is-selected .tree-node')].map(node => node.dataset.selectGoal)"), ["RELEASE"]);
  mark("history back to V1");
  await evaluate("history.back()");
  await goals.waitFor(selected("V1"));
  assert.equal(await evaluate("location.pathname"), prefix + "/goals/V1");
  mark("history forward to RELEASE");
  await evaluate("history.forward()");
  await goals.waitFor(selected("RELEASE"));
  assert.equal(await evaluate("location.pathname"), prefix + "/goals/RELEASE");
  mark("keyboard CORE");
  await goals.evaluate("document.querySelector('.tree-node[data-select-goal=CORE]').focus()", undefined, "person");
  await key("Enter", 13);
  await goals.waitFor(selected("CORE"));
  mark("return RELEASE");
  await goals.click('.tree-node[data-select-goal="RELEASE"]');
  await goals.waitFor(selected("RELEASE"));

  mark("RELEASE event document");
  await goals.waitFor("document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'RELEASE'");
  const timelineItem = "document.querySelector('[data-timeline-item]')";
  if (await goals.evaluate(timelineItem + " != null")) {
    await goals.click("[data-timeline-item]");
    assert.equal(await goals.evaluate("document.querySelector('[data-timeline-item][aria-current=\"true\"]') != null"), true);
  }

  mark("blocked CORE selection and RELEASE recovery");
  await command("Network.setBlockedURLs", { urls: [origin + prefix + "/api/goals/CORE/document*"] }, sessionId);
  await goals.click('.tree-node[data-select-goal="CORE"]');
  // PG094-09: the read goes through the page's request helper, which names an unreachable Host in its own words.
  await goals.waitFor(selected("RELEASE") + " && !document.querySelector('#goal-document-pane').hasAttribute('aria-busy')");
  await waitFor("document.querySelector('[data-toast]')?.textContent?.includes('连不上 Molis Work 服务') || document.querySelector('[data-toast]')?.textContent?.includes('无法读取这条目标正文')");
  assert.equal(await evaluate("location.pathname"), prefix + "/goals/RELEASE");
  mark("unblock CORE and select again");
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await goals.click('.tree-node[data-select-goal="CORE"]');
  await goals.waitFor(selected("CORE"));
  // Current Goals switch in place. GRAPH is archived in the demo: it sits in the 归档 fold and opens in the archive view.
  const opened = ["PLATFORM", "WORKSPACE", "ADOPTION", "CORE", "INTERFACES", "WEB", "DESKTOP"];
  for (const id of opened) {
    mark("repeated selection " + id);
    await goals.click('.tree-node[data-select-goal="' + id + '"]');
    await goals.waitFor(selected(id));
  }
  mark("reload DESKTOP");
  await reloadPage();
  await goals.clientReady();
  await goals.waitFor(selected("DESKTOP"));
  assert.equal(await goals.evaluate("document.querySelector('[data-workspace-goal-title]').textContent"), before.goals.find(goal => goal.goal_id === "DESKTOP").title);
  mark("open archived GRAPH");
  await navigate(() => goals.click('[data-goal-collection-fold=archive] .tree-node[data-select-goal="GRAPH"]'));
  assert.equal(await evaluate("location.pathname"), prefix + "/goals/GRAPH");
  assert.equal(await evaluate("document.body.dataset.boardView"), "archive");
  await goals.clientReady();
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-view]')?.dataset.goalView"), "GRAPH");
  const after = boardSnapshot(store, projectId!);
  assert.deepEqual(after.goals, before.goals);
  assert.deepEqual(after.relations, before.relations);
  assert.equal(after.board.active_goal_id, before.board.active_goal_id);
  mark("all navigation and storage assertions passed");
});

test("browsing does not set a current Goal; archive actions recover, persist on reload and retain the Goal's history", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, projectPlugins: ["goals"] });
  if (!browser) return;
  const { store, before, origin, projectId, sessionId, command, evaluate, waitFor, navigate, reloadPage, goals } = browser;
  // The catalog's project owns the Goal: its pages and Runtime plugin routes are served under the project prefix.
  const prefix = `/projects/${projectId}`;
  const openWork = async () => {
    await goals.clientReady();
    // A Goal page opens on its Frame, whose work view holds the menu; an archived Goal's page shows its actions itself.
    if (await goals.evaluate("Boolean([...document.querySelectorAll('[data-goal-frame-surface]')].some(surface => !surface.hidden))")) await browser.openGoalWork();
    await goals.waitFor("document.querySelector('.goal-more > summary')?.getBoundingClientRect().width > 0");
  };
  await command("Network.enable", {}, sessionId);
  await browser.setViewport(1440, 1100);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/WEB" }, sessionId));
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-view=WEB]')");
  await openWork();
  await goals.click('.goal-more > summary');
  assert.equal(await goals.evaluate("Boolean(document.querySelector('[data-set-active-goal]'))"), false);
  assert.equal(boardSnapshot(store, projectId!).board.active_goal_id, before.board.active_goal_id);
  await reloadPage();
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-view=WEB]')");
  assert.equal(boardSnapshot(store, projectId!).board.active_goal_id, before.board.active_goal_id);

  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/CORE" }, sessionId));
  await openWork();
  await goals.waitFor("document.querySelector('[data-goal-view=" + JSON.stringify("CORE") + "]')");
  await goals.click('.goal-more > summary');
  await goals.waitFor("document.querySelector('[data-goal-archive=" + JSON.stringify("true") + "]')");
  await command("Network.setBlockedURLs", { urls: [origin + prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/archive"] }, sessionId);
  await goals.click('[data-goal-archive="true"]');
  await goals.waitFor("!document.querySelector('[data-goal-archive]').disabled");
  await waitFor("document.querySelector('[data-toast]').textContent.length > 0");
  assert.equal(boardSnapshot(store, projectId!).goals.find(g => g.goal_id === "CORE")!.archived_at, null);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await navigate(() => goals.click('[data-goal-archive="true"]'));
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-archive=" + JSON.stringify("false") + "]')");
  assert.equal(await evaluate("location.pathname"), prefix + "/archive/goals/CORE");
  assert.ok(boardSnapshot(store, projectId!).goals.find(g => g.goal_id === "CORE")!.archived_at);
  await reloadPage();
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-archive=" + JSON.stringify("false") + "]')");
  await openWork();
  await goals.click('.goal-more > summary');
  await navigate(() => goals.click('[data-goal-archive="false"]'));
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-view=" + JSON.stringify("CORE") + "]')");
  assert.equal(await evaluate("location.pathname"), prefix + "/goals/CORE");
  const after = boardSnapshot(store, projectId!);
  assert.equal(after.goals.find(g => g.goal_id === "CORE")!.archived_at, null);
  assert.equal(after.goals.find(g => g.goal_id === "CORE")!.created_at, before.goals.find(g => g.goal_id === "CORE")!.created_at);
  assert.deepEqual(after.goals.filter(g => g.goal_id !== "CORE"), before.goals.filter(g => g.goal_id !== "CORE"));
  assert.deepEqual(after.relations, before.relations);
  assert.equal(after.board.active_goal_id, before.board.active_goal_id);
  const historyId = await goals.evaluate(`document.querySelector('[data-source="journal"]')?.dataset.timelineItem || ""`) as string;
  assert.ok(historyId, "CORE keeps its journal records in the timeline after archive and restore");
  await goals.click(`[data-timeline-item="${historyId}"]`);
  await goals.waitFor("document.querySelector('[data-event-sheet] .event')");
  const body = await goals.evaluate("document.querySelector('[data-event-sheet]')?.textContent || ''") as string;
  assert.match(body, /查看原始记录标识/);
});

test("Sources mutation and Feed reload preserve utility state while fresh Goal links still open Goals", { timeout: 60_000 }, async t => {
  // In the demo project, which enables Feed: Feed is a Runtime plugin (FI-6), and the platform serves its requests only in a project
  // that enables it, so a page without a project shows its stage but cannot add a source.
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, projectPlugins: ["goals", "feed"] });
  if (!browser) return;
  const { origin, projectId, sessionId, command, evaluate, waitFor, click, navigate, reloadPage, openGoalWork, goals } = browser;
  const feed = await pluginFrameBrowser(t, browser, "feed");
  const prefix = `/projects/${projectId}`;
  await browser.setViewport(1440, 1000);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/V1#goal-records-V1" }, sessionId));
  await openGoalWork(); // A Goal opens on its Frame tab; this test works in its workspace view.
  await waitFor("document.body.dataset.desktopSurface === 'goals' && Boolean(document.querySelector('[data-plugin-strip] [data-plugin-id=\"feed\"]'))");
  await click('[data-plugin-strip] [data-plugin-id="feed"]');
  await waitFor("document.body.dataset.desktopSurface === 'feed'");
  await feed.waitFor("document.querySelector('[data-feed-stage-directory]')");
  await feed.click('[data-feed-source-header] [data-feed-add-toggle]');
  await feed.waitFor("!document.querySelector('[data-feed-sources-dialog]')?.hidden");
  await feed.click('[data-feed-choose-kind="rss"]');
  await feed.waitFor("document.querySelector('[data-feed-source-register]')?.dataset.feedSourceRegister === 'rss' && Boolean(document.querySelector('[data-feed-rss-definition]')?.value)");
  const sourceDefinition = await feed.evaluate<string>("document.querySelector('[data-feed-rss-definition]').value");
  // Adding a source completes in place: the panel closes and the new source is selected, without a page load.
  await feed.click('[data-feed-source-register]');
  await feed.waitFor("document.querySelector('[data-feed-sources-dialog]').hidden");
  assert.equal(await evaluate("document.body.dataset.desktopSurface"), "feed");
  assert.equal(await evaluate("location.pathname"), prefix + "/goals/V1");
  const response = await fetch(origin + prefix + "/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/snapshot");
  assert.equal(response.status, 200);
  const snapshot = await response.json();
  assert.ok(snapshot.sources.some((source: { definition_id: string }) => source.definition_id === sourceDefinition));
  await reloadPage();
  await waitFor("document.body.dataset.desktopSurface === 'feed'");
  await feed.waitFor("document.querySelector('[data-feed-directory]')");
  assert.equal(await feed.evaluate("document.querySelector('[data-feed-directory]').dataset.feedPreset"), "feed");
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/RELEASE" }, sessionId));
  await openGoalWork(); // A Goal opens on its Frame tab; this test works in its workspace view.
  await waitFor("document.body.dataset.desktopSurface === 'goals'");
  await goals.waitFor("Boolean(document.querySelector('[data-goal-view=RELEASE]'))");
});

import assert from "node:assert/strict";
import test from "node:test";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { GoalProjectApplication, boardSnapshot } from "./fixtures/goal-application.js";

const PARENT_SNAPSHOT = `(() => {
  const workspace = document.querySelector("[data-workspace]");
  const measure = (el) => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      display: style.display,
      hidden: el.hidden,
      inert: el.hasAttribute("inert"),
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    };
  };
  const workspaceRect = workspace?.getBoundingClientRect();
  const center = workspaceRect
    ? { x: workspaceRect.x + workspaceRect.width / 2, y: workspaceRect.y + Math.max(40, workspaceRect.height / 2) }
    : { x: innerWidth / 2, y: innerHeight / 2 };
  const topHit = document.elementFromPoint(center.x, center.y);
  const goalsFrame = document.querySelector('iframe[data-plugin-frame="goals"]');
  const frameRect = goalsFrame?.getBoundingClientRect();
  let hit = "";
  if (topHit) {
    if (topHit.closest(".tree-pane")) hit = "tree";
    else if (topHit.closest("[data-container-tabs], [data-titlebar-tabs]")) hit = "tabs";
    else if (topHit === goalsFrame) hit = "goals-frame";
    else hit = topHit.tagName.toLowerCase();
  }
  return {
    width: innerWidth,
    height: innerHeight,
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    mobileView: workspace?.dataset.mobileView || "",
    workspaceMode: workspace?.dataset.workspaceMode || "",
    directory: document.querySelector(".tree-pane")?.dataset.desktopDirectory || "",
    drawer: Boolean(workspace?.classList.contains("is-directory-drawer-open")),
    activeTab: document.querySelector(".tab-item.is-active")?.dataset.tabKind || "",
    hasMobileSwitch: Boolean(document.querySelector(".mobile-switch")),
    tree: measure(document.querySelector(".tree-pane")),
    hit,
    frameOffset: frameRect ? { x: center.x - frameRect.x, y: center.y - frameRect.y } : null,
    searchVisible: (() => {
      const search = document.querySelector("[data-global-search-open]");
      if (!search) return false;
      const rect = search.getBoundingClientRect();
      return getComputedStyle(search).display !== "none" && rect.width > 0 && rect.height > 0;
    })(),
  };
})()`;

const goalsSnapshot = (point: { x: number; y: number } | null) => `(() => {
  const measure = (el) => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      display: style.display,
      hidden: el.hidden,
      inert: el.hasAttribute("inert"),
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    };
  };
  const root = document.querySelector('[data-work-surface="goals"]');
  const pt = ${JSON.stringify(point)};
  let innerHit = "";
  if (pt) {
    const node = document.elementFromPoint(pt.x, pt.y);
    if (node) {
      if (node.closest(".tree-pane")) innerHit = "tree";
      else if (node.closest(".document-pane")) innerHit = "document";
      else if (node.closest(".goal-momentum")) innerHit = "graph";
      else innerHit = node.tagName.toLowerCase();
    }
  }
  return {
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    workspaceMode: root?.dataset.workspaceMode || "",
    containerTab: document.querySelector("[data-board-view-tab][aria-current]")?.dataset.boardViewTab || "",
    list: measure(document.querySelector(".goal-list-view")),
    document: measure(document.querySelector(".document-pane")),
    graph: measure(document.querySelector(".goal-momentum")),
    innerHit,
  };
})()`;

type PaneBox = { display: string; hidden: boolean; inert: boolean; x: number; y: number; w: number; h: number } | null;
type PaneSnapshot = {
  width: number;
  height: number;
  overflowX: boolean;
  mobileView: string;
  workspaceMode: string;
  directory: string;
  drawer: boolean;
  activeTab: string;
  containerTab: string;
  hasMobileSwitch: boolean;
  tree: PaneBox;
  list: PaneBox;
  document: PaneBox;
  graph: PaneBox;
  hit: string;
  searchVisible: boolean;
};

async function takeSnapshot(
  evaluate: <T = unknown>(expr: string) => Promise<T>,
  goals: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>["goals"],
): Promise<PaneSnapshot> {
  const parent = await evaluate<{
    width: number; height: number; overflowX: boolean; mobileView: string; workspaceMode: string;
    directory: string; drawer: boolean; activeTab: string; hasMobileSwitch: boolean; tree: PaneBox;
    hit: string; frameOffset: { x: number; y: number } | null; searchVisible: boolean;
  }>(PARENT_SNAPSHOT);
  let inner: { overflowX: boolean; workspaceMode: string; containerTab: string; list: PaneBox; document: PaneBox; graph: PaneBox; innerHit: string } | null = null;
  if (parent.frameOffset) {
    inner = await goals.evaluate<typeof inner>(goalsSnapshot(parent.frameOffset)).catch(() => null);
  }
  return {
    width: parent.width,
    height: parent.height,
    overflowX: parent.overflowX || Boolean(inner?.overflowX),
    mobileView: parent.mobileView,
    workspaceMode: inner?.workspaceMode || parent.workspaceMode,
    directory: parent.directory,
    drawer: parent.drawer,
    activeTab: parent.activeTab,
    containerTab: inner?.containerTab || "",
    hasMobileSwitch: parent.hasMobileSwitch,
    tree: parent.tree,
    list: inner?.list ?? null,
    document: inner?.document ?? null,
    graph: inner?.graph ?? null,
    hit: parent.hit === "goals-frame" ? (inner?.innerHit || "goals-frame") : parent.hit,
    searchVisible: parent.searchVisible,
  };
}

function isShown(pane: PaneSnapshot["tree"]): boolean {
  return Boolean(pane && pane.display !== "none" && pane.h >= 180 && pane.w >= 180);
}

function isHiddenFromUse(pane: PaneSnapshot["tree"]): boolean {
  return !pane || pane.display === "none" || pane.h < 8 || pane.w < 8;
}

test("narrow Goal drawer shows the list, restores the stored view, and keeps work tabs", { timeout: 60_000 }, async (t) => {
  // The demo project under its own address, so the page's change notices reach it like every project's.
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { store, before, sessionId, command, evaluate, waitFor, click, navigate, reloadPage, showGoalStageList, goals } = browser;
  const origin = `${browser.origin}/projects/${browser.projectId}`;
  const inbox = await pluginFrameBrowser(t, browser, "inbox");
  await command("Network.enable", {}, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/goals/INTERFACES" }, sessionId));
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'INTERFACES'");
  const snap = () => takeSnapshot(evaluate, goals);

  let state = await snap();
  assert.equal(state.hasMobileSwitch, false);
  assert.equal(state.activeTab, "item");
  assert.equal(state.drawer, false);
  assert.ok(await goals.evaluate("document.querySelector('[data-goal-node-workspace]')?.hidden === false || document.querySelector('[data-goal-frame-surface]')?.hidden === false"));
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-event-document]')?.dataset.goalView"), "INTERFACES");

  // A Goal page has no list of its own to put in a drawer; the switcher at the bar's left is the navigation, and
  // search heads its list (⌘K opens it from anywhere).
  assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-directory-show]')).display"), "none");
  state = await snap();
  assert.equal(state.directory, "root");
  assert.equal(isHiddenFromUse(state.tree), true);
  await click("[data-plugin-picker-toggle]");
  assert.equal((await snap()).searchVisible, true, "search is one tap away, at the top of the switcher list");
  await click("[data-plugin-picker-toggle]");

  await click('[data-plugin-strip] [data-plugin-id="inbox"]');
  await waitFor(`document.body.dataset.desktopSurface === "inbox" && !document.querySelector("[data-workspace]").classList.contains("is-directory-drawer-open")`);
  state = await snap();
  assert.equal(state.directory, "root");
  assert.equal(state.drawer, false);
  assert.equal(isHiddenFromUse(state.tree), true);
  await inbox.waitFor("document.querySelector('[data-inbox-stage-shell]')?.getBoundingClientRect().height > 180");
  const inboxBox = await evaluate<{top:number;bottom:number;height:number}>("document.querySelector('[data-work-surface=inbox] iframe[data-plugin-frame=inbox]').getBoundingClientRect().toJSON()");
  assert.ok(inboxBox.height > 180 && inboxBox.top >= 0 && inboxBox.bottom <= 844, JSON.stringify(inboxBox));
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor(`document.querySelector(".tree-pane").dataset.desktopDirectory === "root" && !document.querySelector("[data-workspace]").classList.contains("is-directory-drawer-open")`);

  await showGoalStageList();
  await goals.evaluate("document.querySelector('.tree-node[data-select-goal=\"INTERFACES\"]')?.click()");
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'INTERFACES' || document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'INTERFACES'");
  state = await snap();
  assert.equal(state.drawer, false);
  assert.notEqual(state.hit, "tree");

  await command("Network.setBlockedURLs", { urls: [origin + "/api/goals/CORE/document*"] }, sessionId);
  await showGoalStageList();
  await goals.evaluate("document.querySelector('.tree-node[data-select-goal=\"CORE\"]')?.click()");
  // PG094-09: the read goes through the page's request helper, which names an unreachable Host in its own words.
  {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const toastOk = await evaluate<boolean>("Boolean(document.querySelector('[data-toast]')?.textContent.includes('连不上 Molis Work 服务'))");
      const goalOk = await goals.evaluate<boolean>("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE' || document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'CORE'");
      if (toastOk || goalOk) break;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await goals.evaluate("document.querySelector('.tree-node[data-select-goal=\"CORE\"]')?.click()");
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE' || document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'CORE'");

  const app = new GoalProjectApplication(store);
  const beforeCursor = await goals.evaluate<number>("Number(document.querySelector('[data-goal-event-document]')?.dataset.goalEventCursor || 0)");
  // Someone else records a note through Goals' own route; its change notice brings the open Goal up to date (no page polling).
  await browser.web.post(`/projects/${browser.projectId}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/event-note`, { body: "narrow-nav refresh note", idempotency_key: "narrow-nav-refresh-note" });
  await goals.waitFor(`Number(document.querySelector('[data-goal-event-document]')?.dataset.goalEventCursor || 0) > ${beforeCursor}`);
  assert.match(await goals.evaluate<string>("document.querySelector('[data-goal-event-document]')?.textContent || ''"), /narrow-nav refresh note/);

  await reloadPage();
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'CORE' || document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");
  state = await snap();
  assert.equal(state.hasMobileSwitch, false);

  const after = boardSnapshot(store, browser.projectId!);
  assert.deepEqual(after.goals, before.goals);
  assert.deepEqual(after.relations, before.relations);
  assert.deepEqual(after.runs, before.runs);
  assert.ok(app.goalEvents.readState(browser.projectId!, "CORE").goal_event_cursor > beforeCursor);
});

test("narrow list, graph return and desktop side-by-side keep usable geometry", { timeout: 60_000 }, async (t) => {
  const browser = await openGoalBrowser(t);
  if (!browser) return;
  const { store, before, origin, sessionId, command, evaluate, waitFor, click, navigate, goals } = browser;
  await command("Network.enable", {}, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/goals/INTERFACES" }, sessionId));
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'INTERFACES'");
  const snap = () => takeSnapshot(evaluate, goals);
  const waitGraph = () => goals.waitFor(`document.querySelector('[data-work-surface="goals"]')?.dataset.workspaceMode === "graph" && document.querySelector("#goal-momentum-pane") && !document.querySelector("#goal-momentum-pane").hidden && getComputedStyle(document.querySelector("#goal-momentum-pane")).display !== "none" && document.querySelector("#goal-momentum-pane").getBoundingClientRect().height > 180`);

  await click("[data-plugin-picker-toggle]");
  await waitFor(`!document.querySelector("[data-plugin-picker-popover]").hidden && document.querySelector(".plugin-rail").getBoundingClientRect().width > 40`);
  let state = await snap();
  assert.equal(state.width, 390);
  assert.equal(state.overflowX, false);
  assert.equal(isHiddenFromUse(state.tree), true);
  assert.equal(state.hasMobileSwitch, false);
  assert.equal(state.activeTab, "item");
  await click("[data-plugin-picker-toggle]");
  await waitFor(`document.querySelector("[data-plugin-picker-popover]").hidden`);

  const collapsed = await goals.evaluate<boolean>(`(() => {
    const collapse = document.querySelector("[data-goal-collapse]");
    const box = collapse?.getBoundingClientRect();
    if (collapse && box && box.width && box.height) { collapse.click(); return true; }
    return false;
  })()`);
  if (!collapsed) await evaluate(`document.querySelector('[data-plugin-strip] [data-plugin-id="goals"]')?.click()`);
  await goals.evaluate(`document.querySelector("[data-board-view-tab=canvas]")?.click()`);
  await waitGraph();
  state = await snap();
  assert.equal(state.overflowX, false);
  assert.equal(isShown(state.graph), true);
  assert.equal(isHiddenFromUse(state.tree), true);
  assert.equal(state.hit, "graph");
  // Opening the Goals plugin opens its plugin tab (specs/plugin-tab-groups PTG-01～10); the canvas is the board view inside it.
  assert.equal(state.activeTab, "plugin");
  assert.equal(state.containerTab, "canvas");

  await click("[data-plugin-picker-toggle]");
  await waitFor(`!document.querySelector("[data-plugin-picker-popover]").hidden && document.querySelector(".plugin-rail").getBoundingClientRect().width > 40`);
  state = await snap();
  assert.equal(isHiddenFromUse(state.tree), true);
  await click("[data-plugin-picker-toggle]");
  await waitFor(`document.querySelector("[data-plugin-picker-popover]").hidden`);
  await waitGraph();

  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await waitFor(`document.querySelector("[data-workspace]").classList.contains("is-plugin-directory-empty") && document.querySelector("[data-plugin-stage]").getBoundingClientRect().width > 180`);
  state = await snap();
  assert.ok(state.graph);
  assert.ok(state.graph.w > 180 && state.graph.h > 180);
  assert.equal(isHiddenFromUse(state.tree), true);

  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await waitGraph();
  state = await snap();
  assert.equal(state.width, 390);
  assert.equal(state.workspaceMode, "graph");
  assert.equal(isShown(state.graph), true);
  assert.equal(isHiddenFromUse(state.tree), true);
  assert.equal(state.hit, "graph");
  assert.equal(state.hasMobileSwitch, false);

  const after = boardSnapshot(store, DEMO_PROJECT_ID);
  assert.deepEqual(after.goals, before.goals);
  assert.deepEqual(after.relations, before.relations);
  assert.deepEqual(after.runs, before.runs);
});

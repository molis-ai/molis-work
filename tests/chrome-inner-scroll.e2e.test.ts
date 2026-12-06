import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { markNativeWindow } from "./fixtures/native-window.js";

const scrollProbe = (chromeSelector: string, scrollerSelector: string) => `(() => {
  const chrome = document.querySelector(${JSON.stringify(chromeSelector)});
  const scroller = document.querySelector(${JSON.stringify(scrollerSelector)});
  if (!chrome || !scroller) throw new Error("missing " + ${JSON.stringify(chromeSelector)} + " or " + ${JSON.stringify(scrollerSelector)});
  document.querySelector("[data-scroll-pad]")?.remove();
  const pad = document.createElement("div");
  pad.dataset.scrollPad = "1";
  pad.style.cssText = "height:2400px;flex:none;width:100%;pointer-events:none;";
  scroller.append(pad);
  if (scroller.scrollHeight <= scroller.clientHeight) scroller.style.maxHeight = "360px";
  const before = chrome.getBoundingClientRect();
  scroller.scrollTop = 900;
  const after = chrome.getBoundingClientRect();
  return {
    chromeTopBefore: Math.round(before.top),
    chromeTopAfter: Math.round(after.top),
    chromeHeight: Math.round(before.height),
    htmlScroll: document.documentElement.scrollTop,
    bodyScroll: document.body.scrollTop,
    bodyOverflow: getComputedStyle(document.body).overflowY,
    scrollerOverflow: getComputedStyle(scroller).overflowY,
    scrollerTop: scroller.scrollTop,
  };
})()`;

test("Window chrome stays put while chooser, settings, Feed, Artifacts and Goals scroll inside their containers", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded");
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId, homeDirectory } = browser;
  const feed = await pluginFrameBrowser(t, browser, "feed");
  for (const plugin_id of ["feed"] as const) await addProjectPlugin(browser.web, projectId!, plugin_id);

  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const expectContained = async (chrome: string, scroller: string, owner?: Awaited<ReturnType<typeof pluginFrameBrowser>>) => {
    const chromeBox = () => evaluate<{top:number;height:number}>(`(()=>{const r=document.querySelector(${JSON.stringify(chrome)}).getBoundingClientRect();return {top:Math.round(r.top),height:Math.round(r.height)}})()`);
    const before = owner ? await chromeBox() : undefined;
    const read = owner ? owner.evaluate : evaluate;
    const result = await read<{
      chromeTopBefore: number; chromeTopAfter: number; chromeHeight: number; htmlScroll: number; bodyScroll: number;
      bodyOverflow: string; scrollerOverflow: string; scrollerTop: number;
    }>(scrollProbe(owner ? "[data-feed-source-header]" : chrome, scroller));
    if (owner) {
      const after = await chromeBox();
      result.chromeTopBefore = before!.top; result.chromeTopAfter = after.top; result.chromeHeight = after.height;
      assert.deepEqual(await evaluate("[document.documentElement.scrollTop,document.body.scrollTop,getComputedStyle(document.body).overflowY]"), [0,0,"hidden"]);
    }
    assert.equal(result.htmlScroll, 0, JSON.stringify({ chrome, scroller, ...result }));
    assert.equal(result.bodyScroll, 0, JSON.stringify({ chrome, scroller, ...result }));
    assert.equal(result.chromeTopAfter, result.chromeTopBefore, JSON.stringify({ chrome, scroller, ...result }));
    assert.ok(result.chromeHeight > 8, JSON.stringify({ chrome, scroller, ...result }));
    assert.equal(result.bodyOverflow, "hidden", JSON.stringify({ chrome, scroller, ...result }));
    assert.match(result.scrollerOverflow, /auto|scroll|overlay/, JSON.stringify({ chrome, scroller, ...result }));
    assert.ok(result.scrollerTop > 200, JSON.stringify({ chrome, scroller, ...result }));
    await read(`(() => {
      const pad = document.querySelector("[data-scroll-pad]");
      const scroller = pad?.parentElement;
      pad?.remove();
      if (scroller instanceof HTMLElement) scroller.style.maxHeight = "";
    })()`);
  };

  // The chooser (specs/archive/project-arrival-flow): the directory and the project brief scroll on their own; the titlebar,
  // the greeting and the bottom bar never move.
  await markNativeWindow(command, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/" }, sessionId));
  await waitFor("document.body.classList.contains('arrival-page') && document.querySelector('.chooser-dir .mw-dir-row')");
  await expectContained(".arrival-titlebar", ".chooser-dir");
  await expectContained(".chooser-head", ".chooser-dir");
  await expectContained(".arrival-bar", ".chooser-dir");
  await expectContained(".arrival-titlebar", ".chooser-detail");
  await expectContained(".arrival-bar", ".chooser-detail");
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, sessionId);
  await expectContained(".arrival-titlebar", ".chooser-dir");
  await expectContained(".arrival-bar", ".chooser-detail");
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);

  // Settings open in the workbench (specs/artifact-positioning S6): its title bar stays while a category scrolls.
  await navigate(() => command("Page.navigate", { url: origin + "/settings/appearance" }, sessionId));
  await waitFor("document.querySelector('[data-tab-workspace]')?.dataset.exclusive === 'settings' && !!document.querySelector('[data-work-surface=settings] [data-settings-panel=appearance]')", 15_000);
  await expectContained(".immersive-titlebar", "[data-work-surface=settings] [data-settings-stage-body]");

  await navigate(() => command("Page.navigate", { url: origin + "/settings/projects" }, sessionId));
  await waitFor("!!document.querySelector('[data-work-surface=settings] [data-settings-panel=projects] .project-manager-list')", 15_000);
  await expectContained(".immersive-titlebar", ".project-manager-list");
  await expectContained(".project-manager-index-chrome", ".project-manager-list");
  await click("[data-cover-close]");
  await waitFor("!document.querySelector('[data-tab-workspace]')?.dataset.exclusive");

  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("document.body.classList.contains('immersive-workbench') && document.body.dataset.desktopSurface === 'home'");
  const trafficLightClearance = await evaluate<{
    titlebarLeft: number; backLeft: number; hit: string | null; webTitlebarLeft: number;
  }>(`(() => {
    const titlebar = document.querySelector(".immersive-titlebar");
    const back = document.querySelector("[data-workspace-history=back]");
    if (!titlebar || !back) return { titlebarLeft: -1, backLeft: -1, hit: null, webTitlebarLeft: -1 };
    const native = titlebar.getBoundingClientRect();
    const backBox = back.getBoundingClientRect();
    const hit = document.elementFromPoint(22, 16);
    const covered = hit?.closest(".workspace-history-button, .immersive-titlebar");
    document.documentElement.removeAttribute("data-native-desktop");
    const webLeft = titlebar.getBoundingClientRect().left;
    document.documentElement.dataset.nativeDesktop = "true";
    return {
      titlebarLeft: Math.round(native.left),
      backLeft: Math.round(backBox.left),
      hit: covered ? covered.className : null,
      webTitlebarLeft: Math.round(webLeft),
    };
  })()`);
  assert.ok(trafficLightClearance.titlebarLeft >= 87, JSON.stringify(trafficLightClearance));
  assert.ok(trafficLightClearance.backLeft >= trafficLightClearance.titlebarLeft, JSON.stringify(trafficLightClearance));
  assert.equal(trafficLightClearance.hit, null, JSON.stringify(trafficLightClearance));
  assert.ok(trafficLightClearance.webTitlebarLeft <= 2, JSON.stringify(trafficLightClearance));
  assert.equal(await evaluate("document.querySelector('[data-directory-list-title]')"), null);
  assert.equal(await evaluate("document.querySelector('[data-plugin-section=goals]')"), null);
  // Soft Workbench Home (prototype layout): the whole home column scrolls in [data-home-scroll]; the day's events are one section of it.
  // From 960px the project corner lives in [data-top-corner-toggle] while the right-end [data-workspace-chrome] is hidden (POLISH-04/05).
  await expectContained(".immersive-titlebar", "[data-work-surface=home] [data-home-scroll]");
  await expectContained("[data-top-corner-toggle]", "[data-work-surface=home] [data-home-scroll]");
  await expectContained(".workbench-bar", "[data-work-surface=home] [data-home-scroll]");

  await click('[data-plugin-strip] [data-plugin-id="feed"]');
  await waitFor("document.body.dataset.desktopSurface === 'feed' && document.querySelector('[data-work-surface=feed]:not([hidden])') && document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty')");
  await feed.waitFor("document.querySelector('[data-feed-stage-directory]') && document.querySelector('[data-feed-source-header] [data-feed-add-toggle]')?.getBoundingClientRect().width>0");
  // The projects' list opens from the first place (from 960px the right end has no project, POLISH-05 as rewritten).
  await click('[data-top-corner-toggle]');
  const projectMenuHit = await evaluate<{ onTop: boolean; inViewport: boolean }>(`(() => {
    const list = document.querySelector("[data-top-corner-list]");
    if (!list || list.hidden) return { onTop: false, inViewport: false };
    const box = list.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return { onTop: Boolean(hit?.closest("[data-top-corner-list]")), inViewport: box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight };
  })()`);
  // The list opens from the strip, which sits above the work; only reachability matters, not a z-index number.
  assert.ok(projectMenuHit.onTop && projectMenuHit.inViewport, 'Open projects list is reachable above the work surface: ' + JSON.stringify(projectMenuHit));
  await click('[data-top-corner-toggle]');
  // The guarded point checks the actual Feed control and its Host frame after the menu closes.
  await feed.point('[data-feed-source-header] [data-feed-add-toggle]');
  await expectContained(".immersive-titlebar", ".mw-stage-tree", feed);
  await expectContained("[data-top-corner-toggle]", ".mw-stage-tree", feed);
  await expectContained(".workbench-bar", ".mw-stage-tree", feed);

  await click('[data-plugin-strip] [data-plugin-id="artifacts"]');
  await waitFor("document.body.dataset.desktopSurface === 'artifacts' && document.querySelector('[data-artifact-stage-shell]') && document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty')");
  await expectContained(".immersive-titlebar", "[data-artifact-directory]");
  await expectContained("[data-top-corner-toggle]", "[data-artifact-directory]");
  await expectContained(".workbench-bar", "[data-artifact-directory]");

  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && document.querySelector('[data-goal-stage-list]') && document.querySelector('[data-workspace]').classList.contains('is-plugin-directory-empty')");
  await expectContained(".immersive-titlebar", "[data-goal-stage-list]");
  await expectContained("[data-top-corner-toggle]", "[data-goal-stage-list]");
  await expectContained(".workbench-bar", "[data-goal-stage-list]");

  await click('[data-work-surface-open="market"]');
  await waitFor("document.querySelector('[data-work-surface=market]:not([hidden])')");
  await expectContained(".immersive-titlebar", ".plugin-market-body");
});

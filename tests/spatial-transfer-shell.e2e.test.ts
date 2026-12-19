import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host";

const PLUGIN = builtinPluginUuid("feed"), OTHER = builtinPluginUuid("todo"), ABSENT = builtinPluginUuid("risk");

// Every flight that starts is held at its first frame so the test can read where it starts and where it goes; `__land()` ends them.
const HOLD_FLIGHTS = `(() => {
  window.__flights = [];
  new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
    if (!(node instanceof HTMLElement) || !node.classList.contains("craft-transfer")) return;
    const animations = [node, ...node.querySelectorAll("*")].flatMap(element => element.getAnimations());
    animations.forEach(animation => animation.pause());
    const lane = node.querySelector(".craft-transfer__lane"), width = parseFloat(lane.style.width), height = parseFloat(lane.style.height);
    const across = node.getAnimations()[0].effect.getKeyframes(), down = lane.getAnimations().find(one => one.effect.getKeyframes().length > 5).effect.getKeyframes();
    const at = (frame, axis) => parseFloat(frame.translate.split(" ")[axis]);
    window.__flights.push({ node, animations, width, height,
      from: { x: at(across[0], 0) + width / 2, y: at(down[0], 1) + height / 2 },
      to: { x: at(across.at(-1), 0) + width / 2, y: at(down.at(-1), 1) + height / 2 },
      title: node.querySelector("b")?.textContent ?? "", markup: node.querySelectorAll("img, iframe, script, a, foreignObject").length,
      hue: node.style.getPropertyValue("--transfer-hue"), icon: node.querySelector("use")?.getAttribute("href") ?? null, layout: node.dataset.layout });
  }))).observe(document.querySelector("body > .mw-transfer-stage"), { childList: true });
  window.__land = () => window.__flights.splice(0).forEach(flight => flight.animations.forEach(animation => animation.finish()));
  // What is under a point, below the flights.
  window.__under = (point) => {
    const element = document.elementsFromPoint(point.x, point.y).find(one => !one.closest(".mw-transfer-stage"));
    const place = element?.closest("[data-side-tool], [data-side-more], [data-bar-menu], [data-bar-you], [data-tab-add], [data-tab-all], .tab-item, [data-work-state], [data-assistant-composer], [data-side-block], iframe");
    return place ? [...place.attributes].filter(one => one.name.startsWith("data-") || one.name === "class").map(one => one.name + '="' + one.value + '"').join(" ") : element?.tagName ?? null;
  };
})()`;

interface Flight { from: { x: number; y: number }; to: { x: number; y: number }; title: string; markup: number; hue: string; icon: string | null; layout: string; width: number; height: number }

test("spatial transfer in the Workbench: places fall back by what is on screen, a framed page's flight is checked and offset", { timeout: 240_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { evaluate, waitFor, command, sessionId, navigate, origin, projectId, setViewport, click } = browser;
  assert.ok(projectId, "the transfer has a project to start from");
  // The design system rests under automation; this test is about where the flights go. Frames too (srcdoc documents).
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'webdriver', { get: () => false })" }, sessionId);
  // The page's own script reaches the frames' documents on some platforms (macOS) and not on others (Linux CI): set it there too
  // where it has not been, or the frame's design system rests and its catch is never drawn.
  await pluginFrameInitScript(t, browser, `if (navigator.webdriver) Object.defineProperty(navigator, "webdriver", { get: () => false });`);
  browser.observePageClient(PLUGIN, "window.pageHost = host;");
  await setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home' && !!globalThis.molisSpatialTransfer && !!document.querySelector('body > .mw-transfer-stage')");
  assert.deepEqual(await evaluate(`(() => { const stage = document.querySelector("body > .mw-transfer-stage"); return [stage.getAttribute("aria-hidden"), getComputedStyle(stage).pointerEvents, getComputedStyle(stage).position]; })()`),
    ["true", "none", "fixed"], "one stage above the page, hidden from assistive technology and taking no pointer (STF-12)");
  await evaluate(HOLD_FLIGHTS);

  const last = () => evaluate<Flight>("window.__flights.at(-1)");
  const under = (point: { x: number; y: number }) => evaluate<string | null>(`window.__under(${JSON.stringify(point)})`);
  // A page part asks with the page event, from what the person pressed (here: the project's heading).
  const send = async (to: unknown) => {
    const before = await evaluate<number>("window.__flights.length");
    await evaluate(`(() => {
      const source = document.querySelector('[data-work-surface="home"] h1, [data-work-surface="home"] h2');
      const box = source.getBoundingClientRect();
      source.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: box.left + 20, clientY: box.top + box.height / 2 }));
      document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: { to: ${JSON.stringify(to)} } }));
    })()`);
    await waitFor(`window.__flights.length > ${before}`);
    const flight = await last();
    await evaluate("window.__land()");
    return flight;
  };

  // STF-06 at full width: each place is the part of the bar or the strip that stands for it.
  const wide: Array<[unknown, RegExp]> = [
    [{ kind: "shelf" }, /data-side-tool="plugin:system\.shelf/],
    [{ kind: "side-panel", tab: "files" }, /data-side-tool="files"/],
    [{ kind: "assistant-composer" }, /data-assistant-composer/],
    [{ kind: "background-tasks" }, /data-work-state/],
    [{ kind: "project-switcher" }, /data-bar-menu="projects"/],
    [{ kind: "plugin-launcher" }, /data-bar-menu="plugins"/],
    [{ kind: "settings-entry" }, /data-bar-you/],
    [{ kind: "work-item" }, /data-bar-menu="projects"/],
    [{ kind: "tab-strip" }, /data-tab-add/],
    // A plugin that is nowhere on screen: where plugins are chosen.
    [{ kind: "plugin", plugin_id: "00000000-0000-4000-8000-000000000000" }, /data-bar-menu="plugins"/],
  ];
  for (const [to, expected] of wide) {
    const flight = await send(to);
    assert.match((await under(flight.to)) ?? "", expected, `${JSON.stringify(to)} lands on ${await under(flight.to)}`);
  }
  // With no dialog about, the stage stays out of the top layer: an open popover is what the shell reads as a layer in use.
  assert.equal(await evaluate(`document.querySelector("body > .mw-transfer-stage").matches(":popover-open")`), false, "the stage is no open layer");
  // A name that is no place, or a field that is not one, shows nothing.
  await evaluate(`document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: { to: { kind: "elsewhere" } } }))`);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(await evaluate("window.__flights.length"), 0, "an unknown place flies nowhere");
  // A modal dialog open: the flight is lifted above it, and the stage leaves the top layer with its last flight.
  await evaluate(`(() => {
    const dialog = document.createElement("dialog"); dialog.id = "probe-dialog"; document.body.append(dialog); dialog.showModal();
    document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: { to: { kind: "project-switcher" } } }));
  })()`);
  await waitFor("window.__flights.length === 1");
  assert.equal(await evaluate(`document.querySelector("body > .mw-transfer-stage").matches(":popover-open")`), true, "lifted above an open dialog");
  await evaluate(`window.__land(); document.getElementById("probe-dialog").close(); document.getElementById("probe-dialog").remove()`);
  await waitFor(`!document.querySelector("body > .mw-transfer-stage").matches(":popover-open")`);

  // The column open on the Shelf: what goes to the Shelf lands on its block's title, not its tool.
  await click('[data-side-tools] [data-side-tool="plugin:system.shelf/side"]');
  await waitFor(`!!document.querySelector('[data-side-panel] [data-side-block="plugin:system.shelf/side"]')?.getClientRects().length`);
  assert.match((await under((await send({ kind: "shelf" })).to)) ?? "", /data-side-block="plugin:system\.shelf|mw-side-block/, "an open Shelf catches at its block");
  await click('[data-side-tools] [data-side-tool="plugin:system.shelf/side"]');
  await waitFor(`!document.querySelector('[data-side-panel] [data-side-block="plugin:system.shelf/side"]')?.getClientRects().length`);

  // A phone: every tool is folded into the bar's 更多, so the Shelf is caught there (once the bar has folded them, a frame after the resize).
  await setViewport(390, 844, true);
  await waitFor(`innerWidth === 390 && !!document.querySelector('[data-side-tools] [data-side-tool="plugin:system.shelf/side"]')?.hasAttribute("data-tucked")
    && !!document.querySelector("[data-side-tools] [data-side-more]")?.getClientRects().length`);
  const folded = await under((await send({ kind: "shelf" })).to);
  assert.match(folded ?? "", /data-side-more/, `on a phone the Shelf is its folded tool (${folded})`);
  await setViewport(1440, 900);
  await waitFor("innerWidth === 1440");

  // A framed plugin's own flights (STF-05): open Feed in the main area and use its host.
  await click("[data-bar-menu=plugins]");
  await click(`[data-bar-panel=plugins] [data-work-surface-open="${PLUGIN}"]`);
  const frame = await pluginFrameBrowser(t, browser, PLUGIN);
  await frame.clientReady();
  await frame.waitFor("typeof window.pageHost?.transfer?.send === 'function'");
  const frameBox = await evaluate<{ x: number; y: number; width: number; height: number }>(`(() => {
    const frame = [...document.querySelectorAll('iframe[data-plugin-frame="${PLUGIN}"]')].find(one => one.getClientRects().length);
    const box = frame.getBoundingClientRect(); return { x: box.left + frame.clientLeft, y: box.top + frame.clientTop, width: frame.clientWidth, height: frame.clientHeight };
  })()`);
  await frame.evaluate(`(() => {
    const card = document.createElement("article");
    card.setAttribute("data-mw-transfer-source", "");
    // This probe overlaps Feed's positioned toolbar (z-index 5). The real press must land on the card in front of it.
    card.style.cssText = "position:fixed;left:40px;top:60px;width:220px;height:90px;background:#fff;z-index:6";
    card.innerHTML = "<strong>探针卡片</strong><small>来自插件</small>";
    card.id = "probe-card";
    document.body.append(card);
    const drop = document.createElement("div");
    drop.style.cssText = "position:fixed;left:300px;top:200px;width:24px;height:24px";
    drop.id = "probe-drop";
    document.body.append(drop);
    window.releaseDrop = window.pageHost.transfer.registerAnchor("drop", drop);
  })()`);

  const fromFrame = async (script: string) => {
    const before = await evaluate<number>("window.__flights.length");
    await frame.evaluate(script);
    await waitFor(`window.__flights.length > ${before}`);
    const flight = await last();
    return flight;
  };
  // send: the card flies from where it is in the frame, moved by the frame's place on the page.
  const sent = await fromFrame(`window.pageHost.transfer.send({ from: document.getElementById("probe-card"), to: { kind: "shelf" } })`);
  assert.ok(Math.abs(sent.from.x - (frameBox.x + 40 + 110)) < 2 && Math.abs(sent.from.y - (frameBox.y + 60 + 45)) < 6, `offset by the frame: ${JSON.stringify(sent.from)} in ${JSON.stringify(frameBox)}`);
  assert.equal(sent.title, "探针卡片");
  assert.match((await under(sent.to)) ?? "", /data-side-tool="plugin:system\.shelf/);
  await evaluate("window.__land()");

  // C-05 / C-10: a description with markup, an address, an unknown icon and hue, and a box far outside the frame.
  const forged = await fromFrame(`window.pageHost.transfer.send({ to: { kind: "assistant-composer" }, from: {
    rect: { x: -5000, y: 70, width: 99999, height: 40 }, clickPoint: { x: 999999, y: -50 }, layout: "<img>",
    title: '<img src=x onerror="globalThis.pwned=1">伪造', subtitle: "<script>globalThis.pwned=2</script>", icon: "../../evil", hue: "red;background:url(https://evil.example/x)",
    thumbnail: "https://evil.example/x.png" } })`);
  assert.equal(forged.markup, 0, "nothing the page wrote becomes markup");
  assert.match(forged.title, /^<img src=x/, "the words stay words");
  assert.equal(forged.hue, "", "an unknown hue is not used");
  assert.ok(!forged.icon?.includes("evil"), `an unknown icon is not used (${forged.icon})`);
  assert.equal(forged.layout, "card");
  assert.ok(forged.from.x >= frameBox.x && forged.from.x <= frameBox.x + frameBox.width, `the box is cut to the frame (${forged.from.x})`);
  assert.equal(await evaluate("typeof globalThis.pwned"), "undefined");
  await evaluate("window.__land()");
  // A box wholly outside the frame, or not numbers, or a place that is no place: nothing flies.
  for (const script of [
    `window.pageHost.transfer.send({ to: { kind: "shelf" }, from: { rect: { x: 50000, y: 50000, width: 10, height: 10 }, layout: "card", title: "away" } })`,
    `window.pageHost.transfer.send({ to: { kind: "shelf" }, from: { rect: { x: NaN, y: 0, width: 10, height: 10 }, layout: "card", title: "nan" } })`,
    `window.pageHost.transfer.send({ to: { kind: "nowhere" }, from: document.getElementById("probe-card") })`,
  ]) await frame.evaluate(script);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await evaluate("window.__flights.length"), 0, "a refused description flies nowhere");

  // registerAnchor: a precise place of the plugin's own, asked for by the shell; and caught there by the page. The catch mark stays only
  // as long as its animation, so the frame counts it as it comes.
  await frame.evaluate(`(() => {
    const drop = document.getElementById("probe-drop");
    window.__caught = 0;
    new MutationObserver(() => { if (drop.hasAttribute("data-craft-catch")) window.__caught += 1; }).observe(drop, { attributes: true, attributeFilter: ["data-craft-catch"] });
  })()`);
  const precise = await (async () => {
    await evaluate(`document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: { from: document.querySelector("[data-bar-you]"), to: { kind: "plugin", plugin_id: ${JSON.stringify(PLUGIN)}, anchor_id: "drop" } } }))`);
    await waitFor("window.__flights.length === 1");
    return last();
  })();
  assert.ok(Math.abs(precise.to.x - (frameBox.x + 300 + 12)) < 2 && Math.abs(precise.to.y - (frameBox.y + 200 + 12)) < 2, `the registered place, offset: ${JSON.stringify(precise.to)}`);
  await evaluate("window.__land()");
  await frame.waitFor("window.__caught > 0");

  // pull: something comes into the page from the Shelf and the page's element catches it.
  const pulled = await fromFrame(`window.pageHost.transfer.pull({ from: { kind: "shelf" }, to: document.getElementById("probe-drop"), snapshot: { title: "拿进来" } })`);
  assert.match((await under(pulled.from)) ?? "", /data-side-tool="plugin:system\.shelf/, "it starts at the Shelf");
  assert.equal(pulled.title, "拿进来");
  assert.ok(Math.abs(pulled.to.x - (frameBox.x + 312)) < 2, "and goes to the page's element");
  await evaluate("window.__land()");

  // What the person pressed in the frame starts a platform action the shell confirms (T-29, open beside): the frame is asked what was
  // pressed, so the plugin writes no code for it. The frame's press reaches the page before the action it starts (one port, in order).
  await frame.evaluate(`document.getElementById("probe-card").addEventListener("click", () => window.pageHost.openBeside(${JSON.stringify(PLUGIN)}, "probe-item", "探针条目"))`);
  await frame.click("#probe-card");
  await waitFor("window.__flights.length === 1");
  const pressed = await last();
  assert.equal(pressed.title, "探针卡片", "the card the person pressed in the frame");
  assert.ok(Math.abs(pressed.from.y - (frameBox.y + 105)) < 6, `from where it is in the frame (${pressed.from.y})`);
  assert.match((await under(pressed.to)) ?? "", new RegExp(`data-plugin="${PLUGIN}"|data-plugin-frame="${PLUGIN}"`), `into the pane opened beside (${await under(pressed.to)})`);
  await evaluate("window.__land()");
  await frame.evaluate("window.releaseDrop()");

  // STF-10: what nobody pressed. A step of the conversation asks with a place to start from (T-23), and flies as a chip with its words.
  await evaluate(`document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: {
    from: { kind: "plugin", plugin_id: ${JSON.stringify(PLUGIN)} }, to: { kind: "assistant-composer" }, snapshot: { title: "Feed · 读一条" } } }))`);
  await waitFor("window.__flights.length === 1");
  const step = await last();
  assert.equal(step.title, "Feed · 读一条");
  assert.match((await under(step.from)) ?? "", new RegExp(PLUGIN), `out of the plugin's page (${await under(step.from)})`);
  assert.match((await under(step.to)) ?? "", /data-assistant-composer/, "into the conversation's input");
  await evaluate("window.__land()");
  // One plugin's output reached another (T-25), heard on the shell's own stream. Another project's, one from a plugin that is nowhere
  // on screen and one to a plugin that is nowhere on screen fly nothing; between two that are, with one in front, it flies.
  await click("[data-bar-menu=plugins]");
  await click(`[data-bar-panel=plugins] [data-work-surface-open="${OTHER}"]`);
  await waitFor(`[...document.querySelectorAll('[data-work-surface][data-plugin-owner="${OTHER}"]')].some(one => one.getClientRects().length)`);
  const events = pluginPagesFor(browser.homeDirectory).events;
  const moved = (from: string, to: string, project = projectId) => events.transferHint(project, { from: { kind: "plugin", plugin_id: from }, to: { kind: "plugin", plugin_id: to } });
  moved(PLUGIN, OTHER, "another-project"); moved(ABSENT, OTHER); moved(PLUGIN, ABSENT);
  moved(PLUGIN, OTHER);
  await waitFor("window.__flights.length > 0");
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await evaluate("window.__flights.length"), 1, "only the move between two plugins on screen flies");
  const flowed = await last();
  assert.equal(flowed.title, "Feed", "under the name of the plugin it left");
  assert.match((await under(flowed.to)) ?? "", new RegExp(OTHER), `into the plugin it reached (${await under(flowed.to)})`);
  assert.match((await under(flowed.from)) ?? "", new RegExp(PLUGIN), `from the one it came from (${await under(flowed.from)})`);
  await evaluate("window.__land()");
});

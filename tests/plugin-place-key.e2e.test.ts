import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { enablePersonalPlugin, openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

test("91B-0a a plugin sees its own tab through reuse, split, reload and a move to the side", async t => {
  const plugin = builtinPluginUuid("goals"), issues = builtinPluginUuid("issues");
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals", "issues", "pages"] });
  if (!browser) return;
  // The capture shortcut opens the personal space's Issues even from a project.
  await enablePersonalPlugin(browser.web, issues);
  await browser.setViewport(1680, 960);
  // Read the public host each real factory receives, including factories whose mount is null.
  await pluginFrameInitScript(t, browser, `window.molisWorkbenchPluginFactories = new Proxy({}, {
    set(target, key, factory) { target[key] = host => { window.pageHost = host; return factory(host); }; return true; }
  });`);
  const pane = (index: number) => pluginFrameBrowser(t, browser, plugin, undefined,
    `[data-tab-pane]:nth-of-type(${index}) [data-work-surface]:not([hidden]) > iframe[data-plugin-frame="${plugin}"]`);
  const left = await pane(1), right = await pane(2);
  const place = async (frame: typeof left) => {
    await frame.waitFor("window.pageHost");
    return frame.evaluate<string>("pageHost.placeKey");
  };
  const layout = async (selector: string) => {
    await browser.click("[data-layout-open]");
    await browser.click(selector);
  };
  await browser.navigate(() => browser.command("Page.navigate", {
    url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${plugin}`,
  }, browser.sessionId));
  const head = await place(left);
  assert.equal(head, await browser.evaluate("document.querySelector('[data-titlebar-tabs] [data-tab-kind=plugin][aria-current]').dataset.tabId"));
  await left.evaluate("window.firstHost = pageHost; pageHost.openItem(pageHost.pluginId, 'CORE', 'Core')");
  await browser.waitFor("document.querySelector('[data-titlebar-tabs] [data-item-id=CORE][aria-current]')");
  const original = await browser.evaluate<string>("document.querySelector('[data-titlebar-tabs] [data-item-id=CORE]').dataset.tabId");
  assert.notEqual(original, head);
  await left.waitFor(`window.firstHost === pageHost && pageHost.placeKey === ${JSON.stringify(original)}`);

  await layout("[data-layout-split=right]");
  const copy = await place(right);
  assert.equal(copy, await browser.evaluate("document.querySelector('[data-tab-pane]:nth-of-type(2) [data-item-id=CORE][aria-current]').dataset.tabId"));
  assert.notEqual(copy, original);
  assert.equal(await place(left), original);

  // Two slots on the same page can display the same document. Reopening one must not borrow its sibling's place.
  const pages = builtinPluginUuid("pages");
  const store = openPagesStore(browser.homeDirectory, browser.projectId!);
  let itemId: string;
  try { itemId = store.create({ title: "Shared page", body: { type: "doc", content: [{ type: "paragraph" }] } }).id; }
  finally { store.close(); }
  const embed = async (title: string) => {
    await left.evaluate(`(() => {
      const slot = document.body.appendChild(document.createElement("div"));
      slot.style.cssText = "width:200px;height:150px;display:inline-block";
      const view = pageHost.view.embed(slot, ${JSON.stringify({ surface: pages, itemId, title })});
      window[${JSON.stringify(title)}] = () => { view.dispose(); slot.remove(); };
      return view.ready;
    })()`);
    return place(await pluginFrameBrowser(t, browser, pages, `iframe[data-plugin-embedded][title="${title}"]`));
  };
  const first = await embed("firstSlot");
  assert.notEqual(await embed("secondSlot"), first);
  await left.evaluate("firstSlot()");
  assert.equal(await embed("reopenedSlot"), first);

  await browser.reloadPage();
  assert.equal(await place(left), original);
  assert.equal(await place(right), copy);

  await layout("[data-layout-action=to-side]");
  const holder = '#side-panel iframe[data-pane-owner="side"]';
  await browser.waitFor(`document.querySelector('${holder}')?.contentDocument?.querySelector('[data-tab-pane]')`);
  const moved = await pluginFrameBrowser(t, browser, plugin, holder);
  assert.equal(await place(moved), copy);
  assert.equal(await place(left), original);
  await browser.reloadPage();
  await browser.waitFor(`document.querySelector('${holder}')?.contentDocument?.querySelector('[data-tab-pane]')`);
  assert.equal(await place(moved), copy);

  for (const [owner, view] of [[issues, "capture"], [SHELF_PLUGIN_ID, "side"]] as const) {
    const tab = `plugin:${owner}/${view}`;
    await browser.click(`[data-side-tabs] [role=tab][data-side-tab="${tab}"]`);
    const side = await pluginFrameBrowser(t, browser, owner, `[data-side-body="${tab}"] iframe`);
    assert.equal(await place(side), `side:${owner}/${view}`);
    assert.equal(await side.evaluate("pageHost.mount"), null);
  }
});

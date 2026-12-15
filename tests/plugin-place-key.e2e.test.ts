import assert from "node:assert/strict";
import test from "node:test";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { enablePersonalPlugin, openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { until } from "./fixtures/workbench-audit-browser.js";

test("91B-0b a delayed record stays with the chosen copy, even if focus changes before ready", async t => {
  const plugin = builtinPluginUuid("goals");
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals", "pages"] });
  if (!browser) return;
  await browser.setViewport(1680, 960);
  await pluginFrameInitScript(t, browser, `window.molisWorkbenchPluginFactories = new Proxy({}, {
    set(target, key, factory) {
      target[key] = host => {
        window.pageHost = host;
        window.records = []; window.selections = [];
        host.root.addEventListener("molis-work:select-item", event => selections.push(event.detail.itemId));
        const register = host.onOpenRecord;
        host.onOpenRecord = handler => register((request, signal) => {
          records.push([host.placeKey, request.id]);
          return handler(request, signal);
        });
        return factory(host);
      };
      return true;
    }
  });`);
  const surface = `[data-work-surface="${plugin}"]:not([hidden])`;
  const pane = (index: number) => pluginFrameBrowser(t, browser, plugin, undefined,
    `[data-tab-pane]:nth-of-type(${index}) ${surface} > iframe[data-plugin-frame="${plugin}"]`);
  const left = await pane(1), right = await pane(2);
  await browser.navigate(() => browser.command("Page.navigate", {
    url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${plugin}&openItem=CORE`,
  }, browser.sessionId));
  await left.waitFor("window.records");
  // Hold only the second mount, before the frame asks for its own grant. Both panes still use the real bridge.
  await browser.evaluate(`(() => {
    const mount = molisPluginFrames.mount;
    molisPluginFrames.mount = async (root, host, pack, options) => {
      if (pack.id === "${plugin}" && root.hasAttribute("data-pane-clone")) {
        molisPluginFrames.mount = mount;
        window.mountObject = host.mountObject;
        await new Promise(resolve => { window.releaseCopy = resolve; });
      }
      return mount(root, host, pack, options);
    };
    window.replies = [];
    window.ask = id => !document.dispatchEvent(new CustomEvent("molis-work:open-record", {
      cancelable: true, detail: { surface: "${plugin}", request: { id, reason: "link" }, reply: shown => replies.push([id, shown]) }
    }));
  })()`);
  await browser.click("[data-layout-open]");
  await browser.click("[data-layout-split=right]");
  await browser.waitFor("window.releaseCopy");
  const key = (index: number) => browser.evaluate<string>(`document.querySelector('[data-tab-pane]:nth-of-type(${index}) ${surface}').dataset.paneTab`);
  const first = await key(1), copy = await key(2);
  assert.notEqual(first, copy);
  await browser.evaluate(`(() => {
    const root = document.querySelector('[data-tab-pane]:nth-of-type(2) ${surface}');
    for (const itemId of ["V1", "CORE", null]) {
      root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId, intent: itemId ? "open" : "restore" } }));
    }
  })()`);
  assert.equal(await browser.evaluate("ask('V1') && ask('CORE')"), true);
  await browser.evaluate(`document.querySelector('[data-tab-pane] [data-tab-pane-body]').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);
  await browser.waitFor("document.querySelector('[data-tab-pane]').classList.contains('is-focused')");
  await browser.evaluate("releaseCopy()");
  await browser.waitFor("replies.length === 2");
  assert.deepEqual(await browser.evaluate("replies"), [["V1", false], ["CORE", true]]);
  assert.deepEqual(await right.evaluate("selections"), ["CORE"], "the startup restore cannot clear the later explicit selection");
  assert.deepEqual(await right.evaluate("records"), [[copy, "CORE"]]);
  assert.deepEqual(await left.evaluate("records"), []);
  assert.equal(await browser.evaluate("ask('CORE')"), true);
  await browser.waitFor("replies.length === 3");
  assert.deepEqual(await left.evaluate("records"), [[first, "CORE"]]);
  assert.deepEqual(await right.evaluate("records"), [[copy, "CORE"]]);
  const rightPane = "[data-tab-pane]:nth-of-type(2)";
  await browser.click(`${rightPane} [data-item-id=CORE] .tab-item-trigger`);
  await browser.waitFor(`document.querySelector('${rightPane}').classList.contains('is-focused')`);
  await browser.evaluate(`document.querySelector('${rightPane} ${surface}').dispatchEvent(
    new CustomEvent("molis-work:select-item", { detail: { itemId: null, intent: "restore" } }))`);
  assert.equal(await browser.evaluate("ask('CORE')"), true);
  await browser.waitFor("replies.length === 4");
  assert.deepEqual(await right.evaluate("selections"), ["CORE"], "a late empty restore cannot clear the selection after ready either");
  assert.deepEqual(await right.evaluate("records"), [[copy, "CORE"], [copy, "CORE"]], "an already mounted copy claims its own request");
  assert.deepEqual(await left.evaluate("records"), [[first, "CORE"]]);

  const grant = (place: string) => browser.evaluate<string>(`document.querySelector('[data-pane-tab="${place}"]').dataset.pluginPage`);
  const access = (page: string) => browser.evaluate<number>(`molisWorkRequest("/projects/${browser.projectId}/api/ui/locales?locale=zh&page=${encodeURIComponent(page)}", { control: true }).then(() => 200, error => error.status)`);
  const originalPage = await grant(first), copyPage = await grant(copy);
  assert.notEqual(originalPage, copyPage);
  await right.evaluate("pageHost.openItem(pageHost.pluginId, 'PLATFORM', 'Platform')");
  await browser.waitFor(`document.querySelector('${rightPane} [data-item-id=PLATFORM][aria-current]')`);
  await right.waitFor("window.pageHost && selections.includes('PLATFORM')");
  const other = await key(2), otherPage = await grant(other);
  assert.notEqual(otherPage, copyPage);
  assert.equal(await grant(copy), copyPage, "the background tab stays mounted");
  assert.equal(await access(copyPage), 200);
  assert.equal(await grant(first), originalPage);
  await browser.click(`${rightPane} [data-item-id=PLATFORM] [data-tab-close]`);
  await until(() => access(otherPage), status => status === 403, "the closed tab's page grant is released");
  assert.equal(await grant(copy), copyPage);
  assert.equal(await access(copyPage), 200);

  await t.test("a plain container opens a different plugin with its own grant and lifetime", async child => {
    const pages = builtinPluginUuid("pages");
    const store = openPagesStore(browser.homeDirectory, browser.projectId!);
    let pageId: string;
    try { pageId = store.create({ title: "Object in a host container", body: { type: "doc", content: [{ type: "paragraph" }] } }).id; }
    finally { store.close(); }
    const target = { plugin: pages, surface: pages, placeKey: "test-place", reason: "initial" };
    assert.deepEqual(await browser.evaluate(`(async () => {
      const container = document.body.appendChild(document.createElement("div"));
      container.hidden = true;
      const replies = [];
      const closed = mountObject(container, { ...${JSON.stringify(target)},
        record: { request: { id: "${pageId}", reason: "restore" }, reply: shown => replies.push(shown) }
      });
      closed.dispose();
      const ready = await closed.ready;
      container.remove();
      return [ready, replies];
    })()`), [false, [false]], "discarding a hidden mount settles both ready and the pending record");
    assert.equal(await browser.evaluate(`(() => {
      const container = document.body.appendChild(document.createElement("div"));
      container.hidden = true;
      window.view = mountObject(container, { ...${JSON.stringify(target)},
        record: { request: { id: "${pageId}", reason: "link" }, reply: shown => window.openedPage = shown }
      });
      if (view.root.querySelector("iframe") || view.root.dataset.pluginPage) return false;
      container.hidden = false;
      return view.ready;
    })()`), true);
    const direct = await pluginFrameBrowser(child, browser, pages, undefined, `[data-pane-tab="test-place"] > iframe[data-plugin-frame="${pages}"]`);
    await browser.waitFor("window.openedPage !== undefined");
    assert.equal(await browser.evaluate("openedPage"), true);
    assert.deepEqual(await direct.evaluate("[pageHost.pluginId, pageHost.placeKey, pageHost.mountObject === undefined]"), [pages, target.placeKey, true]);
    const directPage = await grant(target.placeKey);
    assert.notEqual(directPage, copyPage);
    await browser.evaluate("view.setVisible(false)");
    await direct.waitFor("!pageHost.scope.visible");
    await browser.evaluate("view.setVisible(true)");
    await direct.waitFor("pageHost.scope.visible");
    await browser.evaluate("(() => { const parent = view.root.parentElement; view.dispose(); parent.remove(); })()");
    await until(() => access(directPage), status => status === 403, "disposing the host handle releases only its grant");
    assert.equal(await access(copyPage), 200);
  });

  await browser.web.delete(`/api/settings/projects/${browser.projectId}/plugins`, {
    plugin_id: plugin, expected_revision: await projectPluginRevision(browser.web, browser.projectId!),
  });
  await browser.waitFor(`!document.querySelector('iframe[data-plugin-frame="${plugin}"]')`);
  await addProjectPlugin(browser.web, browser.projectId!, plugin);
  await browser.waitFor(`document.querySelector('[data-tab-id="${first}"]:not([data-tab-removed])')`);
  await browser.click(`[data-tab-id="${first}"] .tab-item-trigger`);
  await left.waitFor("window.pageHost && selections.includes('CORE')");
  const reopened = await grant(first);
  assert.equal(await access(reopened), 200);
  assert.equal(await access(originalPage), 403);
  assert.equal(await access(copyPage), 403);
});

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

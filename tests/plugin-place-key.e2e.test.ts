import { copyTabBeside, moveTabToSide, pressSideTool } from "./fixtures/workbench-bar.js";
import assert from "node:assert/strict";
import test from "node:test";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { ISSUES_UI_CONTRIBUTION_ID } from "@molis-ai/molis-work-plugin-issues";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codeBundle, NOTES_CLIENT, withStage } from "./fixtures/code-package.js";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { enablePersonalPlugin, openGoalBrowser } from "./fixtures/goal-browser.js";
import { notifyPluginPage, pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { until } from "./fixtures/workbench-audit-browser.js";

const observeShelfHost = `window.molisWorkbenchPluginFactories = new Proxy({}, {
  set(target, key, factory) {
    target[key] = host => {
      window.pageHost = host;
      window.openingUrl = [host.ownPathname(), host.ownHash()];
      return factory(host);
    };
    return true;
  }
});`;

test("91B-0b a delayed record stays with the chosen copy, even if focus changes before ready", async t => {
  const plugin = builtinPluginUuid("goals");
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals", "pages"] });
  if (!browser) return;
  await browser.setViewport(1680, 960);
  browser.observePageClient(builtinPluginUuid("pages"), "window.pageHost = host;");
  browser.observePageClient(plugin, `
    window.pageHost = host;
    window.records = []; window.selections = [];
    host.root.addEventListener("molis-work:select-item", event => selections.push(event.detail.itemId));
    const register = host.onOpenRecord;
    host.onOpenRecord = handler => register((request, signal) => {
      records.push([host.placeKey, request.id]);
      return handler(request, signal);
    });
  `);
  const surface = `[data-work-surface="${plugin}"]:not([hidden])`;
  const pane = (index: number) => pluginFrameBrowser(t, browser, plugin, undefined,
    `[data-tab-pane]:nth-of-type(${index}) ${surface} > iframe[data-plugin-frame="${plugin}"]`);
  const left = await pane(1), right = await pane(2);
  await browser.navigate(() => browser.command("Page.navigate", {
    url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${plugin}&openItem=CORE`,
  }, browser.sessionId));
  // Give the copy an out-of-date tab name. Goals will publish the real one as it opens CORE in the new frame.
  await left.waitFor("window.records && selections.includes('CORE') && document.getElementById('goal-title-CORE')?.textContent");
  const savedTitle = await left.evaluate<string>("document.getElementById('goal-title-CORE').textContent");
  await left.evaluate("pageHost.recordSelected('CORE', 'Earlier core')");
  await browser.waitFor(`document.querySelector('[data-titlebar-tabs] [data-item-id=CORE] .tab-item-name')?.textContent === 'Earlier core'
    && document.title.startsWith('Earlier core')`);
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
  await copyTabBeside(browser);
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
  assert.deepEqual(await browser.evaluate("replies"), [["V1", false]], "only the superseded request has settled");
  await browser.evaluate(`(() => {
    window.originalTab = document.querySelector('[data-tab-id="${first}"] .tab-item-trigger');
    window.copyTab = document.querySelector('[data-tab-id="${copy}"]');
    originalTab.focus();
  })()`);
  assert.equal(await browser.evaluate("copyTab.querySelector('.tab-item-name').textContent"), "Earlier core");
  await browser.evaluate("releaseCopy()");
  await browser.waitFor("replies.length === 2");
  assert.deepEqual(await browser.evaluate("replies"), [["V1", false], ["CORE", true]]);
  assert.deepEqual(await right.evaluate("selections"), ["CORE"], "the startup restore cannot clear the later explicit selection");
  assert.deepEqual(await right.evaluate("records"), [[copy, "CORE"]]);
  assert.deepEqual(await left.evaluate("records"), []);
  assert.equal(await browser.evaluate("document.activeElement === originalTab && document.title.startsWith('Earlier core')"), true,
    "renaming the copy preserves the original tab's keyboard focus and window title");
  assert.deepEqual(await browser.evaluate(`[
    copyTab.isConnected, copyTab.querySelector(".tab-item-name").textContent,
    copyTab.querySelector(".tab-item-trigger").ariaLabel, copyTab.title,
    copyTab.querySelector("[data-tab-close]").title.endsWith(${JSON.stringify(savedTitle)})
  ]`), [true, savedTitle, savedTitle, savedTitle, true]);
  assert.equal(await right.evaluate("document.getElementById('goal-title-CORE')?.textContent"), savedTitle);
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
  // Read the public host each real page receives, including pages whose mount is null.
  browser.observePageClient(issues, "window.pageHost = host;");
  browser.observePageClient(builtinPluginUuid("pages"), "window.pageHost = host; window.openingUrl = [host.ownPathname(), host.ownHash()];");
  browser.observePageClient(plugin, "window.pageHost = host; window.openingUrl = [host.ownPathname(), host.ownHash()];");
  await pluginFrameInitScript(t, browser, observeShelfHost);
  const pane = (index: number) => pluginFrameBrowser(t, browser, plugin, undefined,
    `[data-tab-pane]:nth-of-type(${index}) [data-work-surface]:not([hidden]) > iframe[data-plugin-frame="${plugin}"]`);
  const left = await pane(1), right = await pane(2);
  const place = async (frame: typeof left) => {
    await frame.waitFor("window.pageHost");
    return frame.evaluate<string>("pageHost.placeKey");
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

  await copyTabBeside(browser);
  const copy = await place(right);
  assert.equal(copy, await browser.evaluate("document.querySelector('[data-tab-pane]:nth-of-type(2) [data-item-id=CORE][aria-current]').dataset.tabId"));
  assert.notEqual(copy, original);
  assert.equal(await place(left), original);

  // Two slots on the same page can display the same document. Reopening one must not borrow its sibling's place.
  const pages = builtinPluginUuid("pages");
  const store = openPagesStore(browser.homeDirectory, browser.projectId!);
  const page = (title: string) => store.create({ title, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: title }] }] } }).id;
  let itemId: string, otherId: string;
  try { itemId = page("Shared page"); otherId = page("Opened in place"); }
  finally { store.close(); }
  const embedded = (title: string) => pluginFrameBrowser(t, browser, pages, undefined,
    `[data-plugin-embedded="${pages}"] > [data-surface-host] > iframe[data-plugin-frame="${pages}"][title="${title}"]`);
  const embed = async (title: string, x = 10) => {
    await left.evaluate(`(() => {
      const slot = document.body.appendChild(document.createElement("div"));
      slot.style.cssText = "position:fixed;top:60px;left:${x}px;width:200px;height:150px";
      const view = pageHost.view.embed(slot, ${JSON.stringify({ surface: pages, itemId, title })});
      window[${JSON.stringify(title)}] = () => { view.dispose(); slot.remove(); };
      return view.ready;
    })()`);
    const frame = await embedded(title);
    await frame.waitFor("document.querySelector('.ProseMirror')?.textContent === 'Shared page'");
    return frame;
  };
  const one = await embed("firstSlot"), two = await embed("secondSlot", 240);
  const first = await place(one), second = await place(two);
  assert.deepEqual([first, second], [`embed:${original}/0`, `embed:${original}/1`]);
  await t.test("an embedded view cannot reopen an ancestor, but a different record on that surface can open", async () => {
    const open = (frame: typeof left, surface: string, itemId: string) => frame.evaluate<string | null>(`(() => {
      const slot = window.nestedSlot = document.body.appendChild(document.createElement("div"));
      slot.style.cssText = "position:fixed;inset:0;width:160px;height:100px";
      window.nested = pageHost.view.embed(slot, ${JSON.stringify({ surface, itemId })});
      return nested.ready.then(() => null, error => error.message);
    })()`);
    const cycle = await open(one, plugin, "CORE");
    assert.match(cycle ?? "", /循环/);
    assert.equal(await open(one, pages, itemId), cycle, "direct self-embedding explains the same failure");
    assert.equal(await browser.evaluate("document.querySelectorAll('[data-plugin-embedded]').length"), 2);
    assert.equal(await open(one, plugin, "V1"), null);
    const nested = await pluginFrameBrowser(t, browser, plugin, undefined,
      `[data-plugin-embedded="${plugin}"] > [data-surface-host] > iframe[data-plugin-frame="${plugin}"]`);
    await nested.waitFor("window.pageHost");
    assert.equal(await open(nested, pages, itemId), cycle, "the intermediate page is also an ancestor");
    assert.equal(await open(nested, pages, otherId), null);
    await nested.evaluate("pageHost.openItem(pageHost.pluginId, 'CORE', 'Core')");
    await one.waitFor(`nestedSlot.textContent === ${JSON.stringify(cycle)}`);
    await browser.waitFor("document.querySelectorAll('[data-plugin-embedded]').length === 2");
  });
  await one.evaluate("localStorage.setItem('filter:' + pageHost.placeKey, 'first')");
  await two.evaluate("localStorage.setItem('filter:' + pageHost.placeKey, 'second')");
  const filter = "localStorage.getItem('filter:' + pageHost.placeKey)";
  await two.evaluate(`pageHost.openItem(pageHost.pluginId, "${otherId}", "nextSlot")`);
  const next = await embedded("nextSlot");
  await next.waitFor("document.querySelector('.ProseMirror')?.textContent === 'Opened in place'");
  assert.equal(await place(next), second);
  assert.equal(await next.evaluate(filter), "second");
  assert.equal(await one.evaluate("document.querySelector('.ProseMirror').textContent"), "Shared page");
  assert.equal(await place(left), original);
  await left.evaluate("firstSlot()");
  assert.equal(await place(await embed("reopenedSlot")), first);

  await browser.reloadPage();
  assert.equal(await place(left), original);
  assert.equal(await place(right), copy);
  assert.equal(await (await embed("firstSlot")).evaluate(filter), "first");
  assert.equal(await (await embed("secondSlot", 240)).evaluate(filter), "second");
  await left.evaluate("firstSlot();secondSlot()");
  await browser.waitFor("!document.querySelector('[data-plugin-embedded]')");

  await browser.evaluate(`window.beforeMove = document.querySelector('[data-pane-tab="${copy}"] > iframe[data-plugin-frame]')`);
  await moveTabToSide(browser, copy);
  const holder = `#side-panel [data-side-pane-tab="${copy}"] > [data-pane-tab="${copy}"] > iframe[data-plugin-frame="${plugin}"]`;
  await browser.waitFor(`document.querySelector('${holder}')`);
  assert.equal(await browser.evaluate(`document.querySelector('${holder}') === beforeMove`), true);
  const moved = await pluginFrameBrowser(t, browser, plugin, undefined, holder);
  assert.equal(await place(moved), copy);
  assert.equal(await place(left), original);
  // On reload both copies start from fresh grants. Only the one in the grid owns the window URL.
  await browser.evaluate('history.replaceState(history.state, "", "#main-goal")');
  await browser.reloadPage();
  await browser.waitFor(`document.querySelector('${holder}')`);
  assert.equal(await place(moved), copy);
  assert.equal(await place(left), original);
  assert.deepEqual(await left.evaluate("openingUrl"), ["/", "#main-goal"]);
  assert.deepEqual(await moved.evaluate("openingUrl"), ["", ""]);

  for (const [owner, view] of [[issues, "capture"], [SHELF_PLUGIN_ID, "side"]] as const) {
    const tab = `plugin:${owner}/${view}`;
    await pressSideTool(browser, tab);
    const side = await pluginFrameBrowser(t, browser, owner, `[data-side-body="${tab}"] iframe`);
    assert.equal(await place(side), `side:${owner}/${view}`);
    // A declared plugin surface receives the same mount as an installed package. The integrated Shelf has no plugin mount.
    assert.deepEqual(await side.evaluate("[pageHost.side, pageHost.mount]"), [true, owner === issues
      ? { contribution_id: ISSUES_UI_CONTRIBUTION_ID, surface: "capture", target_slot_id: "workbench.side" }
      : null]);
  }
});

test("a record's own tab stays with it when another one is opened from its list, by Enter as by a click", async t => {
  const plugin = builtinPluginUuid("goals");
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!browser) return;
  await browser.setViewport(1680, 960);
  browser.observePageClient(plugin, "window.pageHost = host;");
  const frame = await pluginFrameBrowser(t, browser, plugin, undefined, `[data-work-surface="${plugin}"]:not([hidden]) > iframe[data-plugin-frame="${plugin}"]`);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${plugin}` }, browser.sessionId));
  // A row as the Manifest declares it (`record_row`), with what the page itself does on Enter, and a control inside another one.
  const list = () => frame.evaluate(`(() => {
    window.inPlace = [];
    const box = document.body.appendChild(document.createElement("div"));
    box.style.cssText = "position:fixed;z-index:9;top:80px;left:20px;background:white";
    box.innerHTML = '<div role="listbox" id="own-rows">' + ["CORE", "PLATFORM", "V1"].map(id =>
      '<div role="option" tabindex="0" data-tree-item data-goal-id="' + id + '"><strong>' + id + '</strong><button type="button">More</button></div>').join("") + '</div>';
    // What reaches the box is the page's to handle; the real page around it is left out of this.
    for (const name of ["click", "keydown"]) box.addEventListener(name, event => event.stopPropagation());
    box.addEventListener("keydown", event => { if (event.key === "Enter") inPlace.push(event.target.closest("[data-goal-id]").dataset.goalId + (event.target.matches("button") ? " control" : "")); });
  })()`);
  const enter = async (selector: string, modifiers = 0) => {
    await frame.evaluate(`document.querySelector('#own-rows ${selector}').focus()`, undefined, "person");
    await frame.waitFor(`document.hasFocus() && document.activeElement.matches('#own-rows ${selector}')`);
    for (const type of ["keyDown", "keyUp"]) await frame.frameCommand("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers, ...(type === "keyDown" ? { text: "\r" } : {}) });
  };
  const inPlace = () => frame.evaluate<string[]>("window.inPlace");
  const tabs = () => browser.evaluate<string[]>("[...document.querySelectorAll('[data-titlebar-tabs] [data-tab-kind=item]')].map(tab => tab.dataset.itemId + (tab.hasAttribute('aria-current') ? ' shown' : ''))");

  await frame.waitFor("window.pageHost");
  await list();
  await enter("[data-goal-id=PLATFORM]");
  assert.deepEqual([await inPlace(), await tabs()], [["PLATFORM"], []], "on the plugin's own tab the page opens it in place");

  await frame.evaluate("document.querySelector('#own-rows').parentElement.remove(); pageHost.openItem(pageHost.pluginId, 'CORE', 'Core')");
  await browser.waitFor("document.querySelector('[data-titlebar-tabs] [data-item-id=CORE][aria-current]')");
  await list();
  await enter("[data-goal-id=PLATFORM] button");
  await enter("[data-goal-id=PLATFORM]", 8);
  await enter("[data-goal-id=CORE]");
  assert.deepEqual([await inPlace(), await tabs()], [["PLATFORM control", "PLATFORM", "CORE"], ["CORE shown"]], "a control in the row, Shift+Enter and the record already shown are the page's own");
  await enter("[data-goal-id=PLATFORM]");
  await browser.waitFor("document.querySelector('[data-titlebar-tabs] [data-item-id=PLATFORM][aria-current]')");
  assert.deepEqual(await tabs(), ["CORE", "PLATFORM shown"], "the one it was opened from keeps its tab");
});

test("91B-0b an embed waits for the target and drops a revoked, failed or closed opening", async t => {
  const goals = builtinPluginUuid("goals"), pages = builtinPluginUuid("pages");
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals", "pages"] });
  if (!browser) return;
  const { projectId, web, goals: owner } = browser;
  const store = openPagesStore(browser.homeDirectory, projectId!);
  let itemId: string;
  try { itemId = store.create({ title: "Embedded page", body: { type: "doc", content: [{ type: "paragraph" }] } }).id; }
  finally { store.close(); }
  browser.observePageClient(builtinPluginUuid("pages"), "window.pageHost = host; window.openingUrl = [host.ownPathname(), host.ownHash()];");
  browser.observePageClient(goals, "window.pageHost = host;");
  await browser.navigate(() => browser.command("Page.navigate", {
    url: `${browser.origin}/projects/${projectId}/?openPlugin=${goals}`,
  }, browser.sessionId));
  await owner.waitFor("window.pageHost");
  await owner.evaluate(`(() => {
    const slot = window.slot = document.body.appendChild(document.createElement("div"));
    slot.style.cssText = "position:fixed;left:20px;top:40px;width:400px;height:260px";
    window.begin = (itemId = "${itemId}", title = "Page", surface = "${pages}") => {
      window.outcome = "waiting";
      window.opened = pageHost.view.embed(slot, { surface, itemId, title });
      opened.ready.then(() => window.outcome = "ready", error => window.outcome = error.message ? "failed" : "empty error");
    };
  })()`);
  const empty = () => browser.waitFor("!document.querySelector('[data-plugin-embedded], [data-surface-host]')");
  const grant = (surface: string) => browser.evaluate<string>(`document.querySelector('[data-work-surface="${surface}"][data-plugin-page]').dataset.pluginPage`);
  const access = (page: string) => browser.evaluate<number>(`molisWorkRequest("/projects/${projectId}/api/ui/locales?locale=zh&page=${page}", { control: true }).then(() => 200, error => error.status)`);
  const source = await grant(goals);
  assert.equal(await access(source), 200);
  for (const args of ["''", "'x'.repeat(1001)", "undefined, 'x'.repeat(1001)", "'/artifacts', '', 'artifacts'"]) {
    await owner.evaluate(`begin(${args})`);
    await owner.waitFor("outcome === 'failed'");
    await empty();
  }
  // Pages reports a missing document through its normal item-unreadable event.
  await owner.evaluate("begin('00000000-0000-4000-8000-000000000000')");
  await owner.waitFor("outcome !== 'waiting'");
  await empty();
  await browser.evaluate(`(() => {
    const mount = molisPluginFrames.mount;
    molisPluginFrames.mount = async (...args) => {
      if (!args[0].hasAttribute("data-surface-host")) return mount(...args);
      molisPluginFrames.mount = mount;
      throw new Error("Target failed to start");
    };
  })()`);
  await owner.evaluate("begin()");
  await owner.waitFor("outcome === 'failed'");
  await empty();

  // Hold the real target after its independent page and port exist, before mountObject settles.
  const hold = async () => {
    await browser.evaluate(`(() => {
      const mount = molisPluginFrames.mount;
      window.releaseTarget = null;
      molisPluginFrames.mount = async (...args) => {
        if (!args[0].hasAttribute("data-surface-host")) return mount(...args);
        molisPluginFrames.mount = mount;
        const result = await mount(...args);
        await new Promise(resolve => window.releaseTarget = resolve);
        return result;
      };
    })()`);
    await owner.evaluate("begin()");
    await browser.waitFor("window.releaseTarget");
    assert.equal(await owner.evaluate("outcome"), "waiting");
    const target = await grant(pages);
    assert.notEqual(target, source);
    assert.equal(await access(target), 200);
    return target;
  };
  const revoked = await hold();
  await browser.evaluate(`molisWorkRequest("/projects/${projectId}/api/host/plugin-pages/${revoked}", { method: "DELETE", body: {} })`);
  assert.equal(await access(revoked), 403);
  await browser.evaluate("releaseTarget()");
  await owner.waitFor("outcome === 'failed'");
  await empty();
  assert.equal(await access(source), 200, "the owner's check cannot grant the target access");

  const closed = await hold();
  await owner.evaluate("opened.dispose()");
  await empty();
  await until(() => access(closed), status => status === 403, "closing during load releases the target page");
  await owner.evaluate("begin()");
  await owner.waitFor("outcome === 'ready'");
  const replacement = await grant(pages);
  await browser.evaluate("releaseTarget()");
  const target = await pluginFrameBrowser(t, browser, pages, undefined, `[data-plugin-embedded] iframe[data-plugin-frame="${pages}"]`);
  await target.waitFor("window.pageHost && pageHost.scope.visible");
  assert.equal(await target.evaluate("pageHost.search"), "", "the target does not inherit the containing page's query");
  await browser.waitFor(`(() => {
    const frame = document.querySelector('[data-plugin-embedded] iframe[data-plugin-frame="${pages}"]');
    const box = frame.getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === frame;
  })()`);
  const left = "document.querySelector('[data-plugin-embedded]').getBoundingClientRect().left";
  const before = await browser.evaluate<number>(left);
  await owner.evaluate("slot.style.left = '100px'");
  await browser.waitFor(`Math.abs(${left} - ${before} - 80) < 1`);
  await owner.evaluate("slot.hidden = true");
  await browser.waitFor("document.querySelector('[data-plugin-embedded]')?.hidden");
  await target.waitFor("!pageHost.scope.visible");
  await owner.evaluate("slot.hidden = false");
  await browser.waitFor("document.querySelector('[data-plugin-embedded]')?.checkVisibility()");
  await target.waitFor("pageHost.scope.visible");
  assert.equal(await grant(pages), replacement, "a late completion cannot replace or close the next opening");
  await web.delete(`/api/settings/projects/${projectId}/plugins`, {
    plugin_id: pages, expected_revision: await projectPluginRevision(web, projectId!),
  });
  await browser.waitFor(`!document.querySelector('[data-work-surface="${pages}"]')`);
  await empty();
  assert.equal(await access(replacement), 403);
  assert.equal(await access(source), 200);
  await owner.evaluate("begin()");
  await owner.waitFor("outcome === 'failed'");
  await empty();

  await addProjectPlugin(web, projectId!, pages);
  await browser.waitFor(`document.querySelector('[data-work-surface="${pages}"]')`);
  const leaving = await hold();
  await web.delete(`/api/settings/projects/${projectId}/plugins`, {
    plugin_id: goals, expected_revision: await projectPluginRevision(web, projectId!),
  });
  await browser.waitFor(`!document.querySelector('iframe[data-plugin-frame="${goals}"]')`);
  await until(() => access(leaving), status => status === 403, "exiting the owner releases a target still opening");
  await browser.evaluate("releaseTarget()");
  await empty();
});

test("91B-0b moving the last tab reads related items once per visit to project home", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null);
  if (!browser) return;
  const { web, projectId, navigate, command, sessionId, origin, waitFor, evaluate } = browser;
  await browser.setViewport(1440, 900);
  const bundle = codeBundle(undefined, (files, manifest) => {
    withStage(files, manifest);
    files[PLUGIN_PACKAGE_FILES.client] = NOTES_CLIENT;
  });
  const plugin = bundle.payload.manifest.plugin_uuid, prefix = `/projects/${projectId}`;
  const { preview_id } = await web.post<{ preview_id: string }>(prefix + "/api/plugin-trust/install/preview", { bundle });
  await web.post(prefix + "/api/plugin-trust/install/confirm", { preview_id, consent: true });
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/?openPlugin=" + plugin }, sessionId));
  const notes = `iframe[data-plugin-frame="${plugin}"]`;
  const main = `[data-tab-pane] [data-work-surface]:not([hidden]) ${notes}`;
  const side = `#side-panel [data-side-pane-tab] ${notes}`;
  const frame = await pluginFrameBrowser(t, browser, plugin, undefined, main);
  await frame.waitFor(`document.querySelector('input[data-field="text"]') && !document.body.hidden`);
  const rendered = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  let reads = 0;
  browser.server.prependListener("request", request => {
    if (new URL(request.url!, origin).pathname === prefix + "/api/placement/related") ++reads;
  });
  for (let i = 1; i <= 10; ++i) {
    await moveTabToSide(browser);
    await waitFor(`document.querySelector('${side}')?.checkVisibility() && !document.querySelector('[data-work-surface=home]').hidden`);
    await until(() => reads, count => count >= i, "project home reads its related items");
    await browser.click("[data-side-block]:not([hidden]):has([data-side-pane-tab]) [data-side-to-main]");
    await waitFor(`document.querySelector('${main}')?.checkVisibility()`);
    await waitFor("document.body.dataset.sideOpen === 'false'");
    await rendered();
    assert.equal(reads, i, `one read per home visit after ${i} round trips`);
  }
});

test("91B-0b a live item moves both ways, keeps editing and ignores a late startup restore in the side", async t => {
  const plugin = builtinPluginUuid("goals");
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!browser) return;
  await browser.setViewport(1440, 900);
  browser.observePageClient(plugin, `
    window.pageHost = host;
    window.selected = [];
    host.root.addEventListener("molis-work:select-item", event => selected.push(event.detail.itemId));
  `);
  await browser.navigate(() => browser.command("Page.navigate", {
    url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${plugin}&openItem=CORE`,
  }, browser.sessionId));
  const id = await browser.evaluate<string>("document.querySelector('[data-titlebar-tabs] [data-item-id=CORE]').dataset.tabId");
  const root = `[data-pane-tab="${id}"]`;
  const frame = await pluginFrameBrowser(t, browser, plugin, undefined, `${root} > iframe[data-plugin-frame="${plugin}"]`);
  await frame.clientReady();
  await frame.waitFor("window.pageHost?.scope.visible && selected.includes('CORE')");
  await frame.waitFor("document.getElementById('goal-title-CORE')?.textContent");
  const savedTitle = await frame.evaluate<string>("document.getElementById('goal-title-CORE').textContent");
  await browser.evaluate(`window.beforeMove = document.querySelector('${root}'); window.grant = beforeMove.dataset.pluginPage`);
  // Use a live Goals form. Its input listener marks an edit dirty, so a visibility refresh defers
  // reselecting the stored Goal and publishing its saved title while this draft is being edited.
  await frame.evaluate(`(() => {
    const form = document.body.appendChild(document.createElement('form'));
    form.dataset.liveForm = 'place-key-editor';
    form.style.cssText = 'position:fixed;top:10px;left:10px;width:150px;height:60px;z-index:2147483647';
    window.editor = form.appendChild(document.createElement('textarea'));
    editor.style.cssText = 'width:100%;height:100%';
    editor.value = '草稿\\n'.repeat(30);
    window.compositions = [];
    editor.addEventListener("compositionstart", () => compositions.push("start"));
    editor.addEventListener("compositionend", event => compositions.push(event.data));
    window.savedHost = pageHost;
  })()`);
  // A real press puts the focus in the frame: a cross-origin frame cannot take it with focus() alone.
  await frame.click('[data-live-form="place-key-editor"] textarea');
  await frame.evaluate("editor.setSelectionRange(0,0)");
  const compose = async () => {
    await frame.frameCommand("Input.imeSetComposition", { text: "wen", selectionStart: 3, selectionEnd: 3 });
    await frame.frameCommand("Input.insertText", { text: "文" });
  };
  await compose();
  await frame.waitFor("compositions.length === 2");
  assert.deepEqual(await frame.evaluate("compositions"), ["start", "文"]);
  assert.equal(await frame.evaluate("editor.form.dataset.liveDirty"), "true", "Goals observed the actual composition as an unsaved edit");
  await frame.evaluate("editor.setSelectionRange(4,6); editor.scrollTop = 31");
  const editing = () => frame.evaluate("[savedHost === pageHost, pageHost.placeKey, editor.value, editor.selectionStart, editor.selectionEnd, editor.scrollTop, document.activeElement === editor]");
  const before = await editing();
  assert.deepEqual(before, [true, id, "文" + "草稿\n".repeat(30), 4, 6, 31, true]);
  await moveTabToSide(browser, id);
  const side = `#side-panel [data-side-pane-tab="${id}"]`;
  await browser.waitFor(`document.querySelector('${side} > ${root}') === beforeMove && beforeMove.getBoundingClientRect().height > 0`);
  await frame.waitFor("document.hasFocus() && document.activeElement === editor");
  assert.deepEqual(await editing(), before);
  assert.equal(await browser.evaluate("document.querySelector('#side-panel iframe[data-pane-owner],#side-panel [data-side-pane-src]')"), null);
  assert.equal(await browser.evaluate(`new Promise(resolve => {
    const event = new CustomEvent("molis-work:open-record", { cancelable: true, detail: { surface: "${plugin}", request: { id: "CORE", reason: "link" }, reply: resolve } });
    if (document.dispatchEvent(event)) resolve(false);
    beforeMove.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: null, intent: "restore" } }));
  })`), true);
  await frame.evaluate("pageHost.recordSelected('CORE', 'Edited core')");
  const sideTitle = `[data-side-block]:has(${side.replace("#side-panel ", "")}) [data-side-label]`;
  const returnToEditor = async () => {
    await browser.click("[data-side-block]:not([hidden]) [data-side-switch]");
    await browser.click("[data-side-panel] [data-choice='1']");
  };
  await browser.waitFor(`document.querySelector('${sideTitle}').textContent === "Edited core"`);
  assert.equal(await frame.evaluate("selected.includes(null)"), false);
  await pressSideTool(browser, "files");
  await frame.waitFor("!pageHost.scope.visible");
  assert.equal(await browser.evaluate("beforeMove.isConnected && !beforeMove.checkVisibility()"), true);
  await returnToEditor();
  await frame.waitFor("pageHost.scope.visible && pageHost === savedHost");
  // A visibility refresh must leave the unsaved edit alone while the form is still dirty.
  notifyPluginPage(browser, plugin);
  const width = () => browser.evaluate<number>("Number(document.querySelector('.side-panel-divider').getAttribute('aria-valuenow'))");
  const initial = await width();
  await browser.evaluate("document.querySelector('.side-panel-divider').dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft'}))");
  assert.ok(await width() > initial);
  const tool = `plugin:${SHELF_PLUGIN_ID}/side`;
  await pressSideTool(browser, tool);
  await browser.waitFor(`document.querySelector('[data-side-body="${tool}"] iframe[data-side-frame]')?.contentDocument?.readyState === 'complete'`);
  await browser.evaluate(`window.toolPage = document.querySelector('[data-side-body="${tool}"] iframe').contentDocument`);
  await frame.waitFor("!pageHost.scope.visible");
  assert.equal(await browser.evaluate("beforeMove.isConnected && !beforeMove.checkVisibility()"), true);
  await returnToEditor();
  await frame.waitFor("pageHost.scope.visible");
  await browser.setViewport(700, 900);
  await browser.waitFor("innerWidth === 700 && beforeMove.getClientRects().length > 0");
  await browser.setViewport(1440, 900);
  await browser.click("[data-side-block]:not([hidden]):has([data-side-pane-tab]) [data-side-to-main]");
  await browser.waitFor(`document.querySelector('[data-tab-pane-body] > ${root}') === beforeMove && !beforeMove.hidden`);
  assert.equal(await browser.evaluate("beforeMove.dataset.pluginPage === grant"), true);
  const title = `document.querySelector('[data-titlebar-tabs] [data-tab-id="${id}"] .tab-item-name').textContent`;
  assert.equal(await browser.evaluate(title), "Edited core");
  await frame.waitFor("document.hasFocus() && document.activeElement === editor");
  assert.deepEqual(await editing(), before);
  assert.equal(await browser.evaluate(`document.querySelector('[data-side-body="${tool}"] iframe').contentDocument === toolPage`), true);
  await compose();
  await frame.waitFor("compositions.length === 4");
  assert.deepEqual(await frame.evaluate("compositions"), ["start", "文", "start", "文"]);
  assert.equal(await frame.evaluate("editor.value"), "文草稿\n文\n" + "草稿\n".repeat(28));
  // Discard the probe's draft. A fresh invalidation can now republish the stored title.
  await frame.evaluate("editor.form.remove()");
  notifyPluginPage(browser, plugin);
  await browser.waitFor(`${title} === ${JSON.stringify(savedTitle)}`);
  assert.equal(await browser.evaluate(`document.querySelector('[data-tab-pane-body] > ${root}') === beforeMove && beforeMove.dataset.pluginPage === grant`), true);
  assert.equal(await frame.evaluate("pageHost === savedHost && pageHost.placeKey === " + JSON.stringify(id)), true);
  await moveTabToSide(browser, id);
  await browser.waitFor(`document.querySelector('${sideTitle}')?.textContent === ${JSON.stringify(savedTitle)}`);
  await frame.evaluate("pageHost.recordGone('CORE')");
  await browser.waitFor(`document.querySelector('${side} [data-tab-gone-stage="${id}"]') && !beforeMove.isConnected`);
  await browser.click(`${side} [data-tab-gone-stage] button`);
  await browser.waitFor(`!document.querySelector('${side}')`);
  assert.equal(await browser.evaluate(`document.querySelector('[data-side-body="${tool}"] iframe').contentDocument === toolPage`), true);
});

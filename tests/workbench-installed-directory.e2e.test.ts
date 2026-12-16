import { openGlobalSearch } from "./fixtures/workbench-bar.js";
import assert from "node:assert/strict";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codeBundle, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("an open workbench follows a non-bundled plugin's navigation, links, rows and frame styles", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const server = await serveTestHost(t, { home: h.home, host: h.host });
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(780, 493);
    await page.command("Network.enable");
    await page.command("Network.setExtraHTTPHeaders", { headers: { "Accept-Language": "ja" } });
    await page.command("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
    const project = server.origin + "/projects/" + h.reference.project_id + "/";
    const tile = `[data-plugin-tile="${PACKAGE_PLUGIN_ID}"]`;
    const tileExists = `!!document.querySelector(${JSON.stringify(tile)})`;
    await page.command("Page.navigate", { url: project });
    await page.wait("document.querySelector('[data-plugin-strip]') && window.molisShellStreams?.size");
    assert.equal(await page.evaluate(tileExists), false);
    assert.equal(await page.evaluate("document.documentElement.lang"), "ja");
    assert.equal(await page.evaluate("Intl.DateTimeFormat().resolvedOptions().timeZone"), "America/Los_Angeles");
    await page.evaluate("window.beforeInstall = document");

    const alias = "field-notebook";
    await h.install(codeBundle(undefined, (files, manifest) => {
      const descriptor = { contribution_id: manifest.plugin_uuid + ".notes", kind: "primary-page", label: manifest.name, slots: [], surfaces: [
        { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
        { surface_id: "source-workbench", target_slot_id: "workbench.main", format: "declarative-html" },
        { surface_id: "persisted-detail", target_slot_id: "workbench.main", format: "declarative-html" },
      ] };
      files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!
        .replace("views: []", `views: [{ descriptor: ${JSON.stringify(descriptor)} }]`)
        .replace("handle: () => read() },", `handle: (_, input) => [{ id: input.object_id || 'shore', text: 'Coast </script><em>Bay</em>' }, ...read()] },
          { capability_id: "fixture.notes.detail", version: 1, handle: (_, input) => read().filter(note => note.id === input.object_id) },`);
      const list = manifest.actions!.find(action => action.capability_id === PACKAGE_ACTIONS.list)!;
      manifest.actions = [...manifest.actions!.map(action => action === list
        ? { ...action, action: { ...action.action, input_schema: { type: "object", properties: { object_id: { type: "string" }, tab: { type: "string" } } } } } : action),
        { ...list, capability_id: "fixture.notes.detail", action: { ...list.action, local_id: "notes.detail",
          input_schema: { type: "object", properties: { object_id: { type: "string" } }, required: ["object_id"], additionalProperties: false } } }];
      manifest.ui.page_routes = [{ route_id: "note", path: "/field-notebook/:object_id", query: ["tab"] }];
      manifest.ui.contributions = [descriptor.contribution_id];
      manifest.ui.views = [{ slot: "stage", view_id: "notes", title: manifest.name, deep_link_aliases: [alias], stage_surfaces: ["workbench", "source-workbench"], stage_data: { action: PACKAGE_ACTIONS.list, input: ["object_id", "tab"], object_action: "fixture.notes.detail" } }];
      manifest.ui.search_row = { selector: "[data-note-key]", id_dataset: "noteKey" };
      manifest.ui.record_row = { selector: "[data-log-key]", id_dataset: "logKey" };
      manifest.ui.style_features = ["companion-panels"];
      files[PLUGIN_PACKAGE_FILES.client] = `export default host => {
        const [note] = host.view.initial.data;
        if (host.mount.surface === "source-workbench") {
          host.root.textContent = note.text;
          host.root.dataset.sourceNote = note.id;
          host.root.tabIndex = -1;
          host.root.addEventListener("molis-work:select-item", event => {
            if (event.detail.intent !== "open") return;
            event.preventDefault();
            host.root.dataset.sourceVisibleAtOpen = String(!document.body.hidden);
            host.root.focus();
          });
          return;
        }
        host.root.dataset.firstNote = note.id;
        host.root.dataset.firstText = note.text;
        host.root.addEventListener("molis-work:select-item", event => {
          if (event.detail.view !== note.id || event.detail.intent !== "open") return;
          event.preventDefault();
          const row = host.root.querySelector("[data-note-key]");
          host.root.dataset.noteVisibleAtOpen = String(!document.body.hidden);
          row.click();
          row.focus();
        });
        const reload = document.createElement("button");
        reload.dataset.reloadNotes = "";
        reload.onclick = async () => {
          await host.invokeAction({ capability_id: "fixture.notes.add" }, { text: "Cliff" });
          const { data } = await host.view.readData();
          if (data[0].id !== note.id) throw new Error("the list lost its opening parameter");
          const created = data.at(-1);
          const detail = await host.view.readData({ object: { surface: "workbench", id: created.id } });
          if (detail.data.length === 1 && detail.object.id === created.id) reload.textContent = detail.data[0].text;
        };
        host.root.innerHTML = '<button data-note-key="shore">Shore</button><button data-log-key="ridge">Ridge</button>';
        const open = document.createElement("button");
        open.dataset.noteSource = "";
        open.textContent = "Open source";
        open.onclick = () => host.openView({ surface: "source-workbench", id: note.id, intent: "open" });
        host.root.append(reload, open);
        host.root.querySelector('[data-note-key]').onclick = () => { host.root.dataset.opened = 'shore'; };
      };`;
    }));
    await page.wait(tileExists);
    assert.equal(await page.evaluate("window.beforeInstall === document"), true);
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const child = await pluginFrameBrowser(t, driver, PACKAGE_PLUGIN_ID, undefined, `[data-work-surface="${PACKAGE_PLUGIN_ID}"] iframe[data-plugin-frame]`);
    const surface = `[data-work-surface="${PACKAGE_PLUGIN_ID}"]`;
    const pending = Promise.withResolvers<void>();
    const off = browser.on("Fetch.requestPaused", () => pending.resolve());
    await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/stage/" + PACKAGE_PLUGIN_ID + "*" }] });
    try {
      await page.click("[data-bar-menu=plugins]");
      await page.click(`${tile} [data-work-surface-open]`);
      await pending.promise;
      await page.wait(`document.querySelector('${surface}[aria-busy=true] > iframe')?.isConnected`);
      await page.wait(`document.querySelector('${surface} > .mw-spinner svg')?.checkVisibility({ opacityProperty: true })`);
      const size = await page.evaluate<number>(`document.querySelector('${surface} > .mw-spinner svg').getBoundingClientRect().width`);
      assert.ok(size > 0);
      assert.equal(await page.evaluate(`document.querySelector('${surface}').inert`), true);
    } finally {
      off();
      await page.command("Fetch.disable");
    }
    await child.waitFor("document.querySelector('[data-note-key]')");
    await page.wait(`!document.querySelector('${surface} > .mw-spinner') && !document.querySelector('${surface}').inert`);
    assert.equal(await child.evaluate("document.querySelector('[data-ui-client-root]').dataset.firstNote"), "shore");
    assert.equal(await child.evaluate("document.querySelector('[data-ui-client-root]').dataset.firstText"), "Coast </script><em>Bay</em>");
    await child.click("[data-reload-notes]");
    await child.waitFor("document.querySelector('[data-reload-notes]').textContent === 'Cliff'");
    await page.click("[data-directory-toggle]");
    await page.wait("document.querySelector('[data-directory-list] .mw-text-dir')?.checkVisibility()");
    assert.equal(await page.evaluate("document.querySelector('[data-workspace]').dataset.directory"), "over");
    assert.equal(await page.evaluate("!!document.querySelector('[data-directory-list] iframe, [data-note-key], [data-log-key]')"), false, "the package's page stays inside its frame");
    assert.equal(await page.evaluate("window.beforeInstall === document"), true);
    await page.evaluate(openGlobalSearch);
    await page.evaluate(`(() => {
      const input = document.querySelector('[data-global-search]');
      input.value = '${PACKAGE_PLUGIN_ID}';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await page.wait(`!!document.querySelector('[data-global-search-dialog][open] [data-global-search-id="${PACKAGE_PLUGIN_ID}"]')`);
    await page.command("Page.navigate", { url: project + "?openPlugin=" + alias + "&openItem=shore" });
    await child.waitFor("document.querySelector('[data-opened=shore]')");
    assert.ok(await child.evaluate("!!document.querySelector('link[href$=\"/feature-companion-panels.css\"]')"));
    await child.evaluate("document.querySelector('[data-log-key]').dispatchEvent(new MouseEvent('click', { bubbles:true, ctrlKey:true }))");
    await page.wait("!!document.querySelector('[data-tab-id][title*=ridge i], [data-tab-id][aria-label*=ridge i]') || [...document.querySelectorAll('[data-tab-id]')].some(el => el.textContent.includes('ridge'))");

    // A detail query takes its object from the chosen row, even after opening a filtered list by a different object id.
    await page.command("Page.navigate", { url: project + "field-notebook/landing?tab=current" });
    await child.waitFor("document.querySelector('[data-first-note=landing]')");
    assert.equal(await page.evaluate("document.querySelector('[data-plugin-stage]').inert"), false);
    await child.click("[data-reload-notes]");
    await child.waitFor("document.querySelector('[data-reload-notes]').textContent === 'Cliff'");

    // A plugin's second main area (its declared stage_surfaces) opens from its own page in a frame of its own, takes the focus,
    // and opens again after its group was closed (129-2 #3315; the plugin-drawn directory that also led there is gone, decision 104).
    await page.command("Page.navigate", { url: project + "?openPlugin=" + alias });
    await child.waitFor("!document.body.hidden && document.querySelector('[data-note-source]')?.checkVisibility()");
    const source = PACKAGE_PLUGIN_ID + ":source-workbench";
    const preview = await pluginFrameBrowser(t, driver, source, undefined, `[data-work-surface="${source}"] iframe[data-plugin-frame]`);
    await child.click("[data-note-source]");
    await preview.waitFor("!document.body.hidden && document.querySelector('[data-source-note=shore]')?.checkVisibility()");
    assert.equal(await preview.evaluate("document.querySelector('[data-source-note]').textContent"), "Coast </script><em>Bay</em>");
    await preview.waitFor("document.hasFocus() && document.activeElement?.dataset.sourceNote === 'shore'");
    assert.equal(await preview.evaluate("document.querySelector('[data-source-note]').dataset.sourceVisibleAtOpen"), "true");
    const group = `[data-tab-kind="plugin"][data-plugin="${PACKAGE_PLUGIN_ID}"]`;
    await page.click(group + " [data-tab-close]");
    await page.wait(`!document.querySelector('${group}') && !document.querySelector('[data-work-surface="${source}"] iframe')`);
    await page.evaluate(`document.querySelector('${tile} [data-work-surface-open]').click()`);
    await child.waitFor("!document.body.hidden && document.querySelector('[data-note-source]')?.checkVisibility()");
    await child.click("[data-note-source]");
    await preview.waitFor("!document.body.hidden && document.hasFocus() && document.activeElement?.dataset.sourceNote === 'shore'");
    await page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await page.command("Page.navigate", { url: project + "?openPlugin=" + alias });
    await child.waitFor("innerWidth <= 390 && document.querySelector('[data-note-source]') && !document.body.hidden");
    await child.click("[data-note-source]");
    await preview.waitFor("!document.body.hidden && document.hasFocus() && document.activeElement?.dataset.sourceNote === 'shore'");

    await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true });
    await page.wait("!(" + tileExists + ")");
  } finally { await browser.close(); }
});

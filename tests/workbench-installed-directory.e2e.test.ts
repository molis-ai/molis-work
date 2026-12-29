import { openGlobalSearch } from "./fixtures/workbench-bar.js";
import assert from "node:assert/strict";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codeBundle, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, withStage } from "./fixtures/code-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { settingsOnlyPlugin } from "./fixtures/plugin-settings-frame.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("an action-only installation serves its actions without mounting a workbench page", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const server = await serveTestHost(t, { home: h.home, host: h.host });
  await h.install(codeBundle());
  const add = await h.operation("notes.add"), list = await h.operation("notes.list");
  assert.ok(add && list);
  assert.equal(await h.client.invoke(h.person, add, { text: "Action only" }), true);
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  try {
    const page = await browser.page();
    await page.command("Page.navigate", { url: server.origin + "/projects/" + h.reference.project_id + "/" });
    await page.wait("document.querySelector('[data-plugin-strip]') && window.molisShellStreams?.size");
    assert.deepEqual(await h.client.invoke(h.person, list, {}), [{ id: "1", text: "Action only" }]);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-work-surface="${PACKAGE_PLUGIN_ID}"]').length`), 0);
  } finally { await browser.close(); }
});

test("an installed page missing a declared main surface explains why the page cannot open", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const server = await serveTestHost(t, { home: h.home, host: h.host });
  await h.install(codeBundle(undefined, (files, manifest) => {
    withStage(files, manifest);
    manifest.ui.views = [{ ...manifest.ui.views![0]!, stage_surfaces: ["workbench", "reader"] }];
    files[PLUGIN_PACKAGE_FILES.client] = "export default host => { host.root.textContent = 'Incomplete page'; }";
  }));
  assert.ok(await h.operation("notes.list"), "the installation is running");
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  try {
    const page = await browser.page();
    await page.viewport(1513, 946);
    await page.command("Page.navigate", { url: server.origin + "/projects/" + h.reference.project_id + "/?openPlugin=" + PACKAGE_PLUGIN_ID });
    await page.wait("document.querySelector('[data-plugin-strip]') && window.molisShellStreams?.size");
    const target = `[data-work-surface="${PACKAGE_PLUGIN_ID}"]`;
    assert.equal(await page.evaluate(`document.querySelectorAll('${target}').length`), 1);
    await page.wait(`document.querySelector('${target}[data-project-plugin-unavailable] [role=alert]')?.checkVisibility()`);
    assert.ok(await page.evaluate(`document.querySelector('${target} p').innerText.trim()`));
    assert.equal(await page.evaluate(`document.querySelector('${target} iframe, ${target} [data-project-plugin-restart]')`), null);
    if (await page.evaluate("document.querySelector('[data-workspace]').dataset.directory === 'closed'")) {
      await page.click("[data-directory-toggle]");
    }
    await page.wait(`document.querySelector('${target}').getBoundingClientRect().left > 100`);
    for (const tag of ["h2", "p"]) {
      const center = await page.evaluate<number>(`(() => {
        const text = document.createRange();
        text.selectNodeContents(document.querySelector('${target} ${tag}'));
        const { left, right } = text.getBoundingClientRect();
        return (left + right) / 2;
      })()`);
      assert.ok(Math.abs(center - 1513 / 2) <= 1, `unavailable plugin ${tag} at ${center}`);
    }
  } finally { await browser.close(); }
});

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
        const refresh = document.createElement("button");
        refresh.dataset.refreshNotes = "";
        refresh.textContent = "Refresh";
        refresh.onclick = async () => {
          try {
            const { data } = await host.view.readData({ input: { tab: "all" } });
            refresh.textContent = data[0].text;
          } catch (failure) {
            const { message, code, status, callId, recovery } = failure;
            const toast = document.createElement("div");
            toast.className = "mw-toast";
            host.root.append(toast);
            molisWorkRequest.toast(toast, failure);
            refresh.textContent = JSON.stringify({ message, code, status, callId, recovery, raw: failure.body });
          }
        };
        host.root.append(reload, open, refresh);
        host.root.querySelector('[data-note-key]').onclick = () => { host.root.dataset.opened = 'shore'; };
        host.root.querySelector('[data-log-key]').onclick = event => {
          if (!event.ctrlKey) host.root.dataset.opened = 'ridge';
        };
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
    // A page may offer the step named by the Host, but does not receive the HTTP response body.
    const refusal = { error: "Reconnect the account", code: "example.account_unavailable", recovery: "reconnect",
      call_id: "a3bb70df-d8df-48a4-8243-7b431fd529cb", details: { internal: true } };
    const paused = Promise.withResolvers<string>();
    const unlisten = browser.on("Fetch.requestPaused", event => paused.resolve(String(event.requestId)));
    const result = "document.querySelector('[data-refresh-notes]').textContent";
    await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/stage/" + PACKAGE_PLUGIN_ID + "?tab=all" }] });
    try {
      await child.click("[data-refresh-notes]");
      await page.command("Fetch.fulfillRequest", { requestId: await paused.promise, responseCode: 503,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify(refusal)).toString("base64") });
      await child.waitFor(result + " !== 'Refresh'");
      assert.deepEqual(JSON.parse(await child.evaluate<string>(result)), {
        message: refusal.error, code: refusal.code, status: 503, callId: refusal.call_id, recovery: refusal.recovery,
      });
      const toast = "document.querySelector('.mw-toast.is-visible')";
      assert.equal(await child.evaluate(toast + ".querySelector('[data-molis-call-id]').dataset.molisCallId"), refusal.call_id);
      assert.equal(await child.evaluate(toast + ".querySelector('[data-molis-failure-step]').getAttribute('href')"), "/settings/connections");
    } finally {
      unlisten();
      await page.command("Fetch.disable");
    }
    // A background refresh during account preparation must settle even if the person stays.
    const cancelled = await page.evaluate<string>("globalThis.t.text('common.error.cancelled')");
    const reads = `performance.getEntriesByType('resource').filter(r => r.name.endsWith('/api/stage/${PACKAGE_PLUGIN_ID}?tab=all')).length`;
    const before = await page.evaluate<number>(reads);
    await page.evaluate("globalThis.molisWorkAccountTransition.prepare('reload')");
    try {
      await child.evaluate("document.querySelector('[data-refresh-notes]').click()");
      await child.waitFor(`JSON.parse(${result}).message === ${JSON.stringify(cancelled)}`);
      assert.equal(await page.evaluate(reads), before, "account preparation starts no page read");
    } finally {
      await page.evaluate("globalThis.molisWorkAccountTransition.resume()");
    }
    await child.waitFor("!document.body.inert");
    await child.click("[data-refresh-notes]");
    await child.waitFor("document.querySelector('[data-refresh-notes]').textContent === 'Coast </script><em>Bay</em>'");
    assert.equal(await page.evaluate(reads), before + 1, "the same page can refresh after resuming");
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

    await page.command("Page.navigate", { url: project + "?openPlugin=" + alias + "&openItem=ridge" });
    await child.waitFor("document.querySelector('[data-opened=ridge]')");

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
    // A page paints no ground of its own, hidden or shown: the sheet that holds it shows through (decision 110).
    const backgrounds = "[document.documentElement, document.body].map(node => getComputedStyle(node).backgroundColor)";
    await child.waitFor("document.body.hidden");
    assert.deepEqual(await child.evaluate(backgrounds), ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);

    // Closing this group disposes its live preview. The next tab can open the declared surface in a new frame.
    const group = `[data-tab-kind="plugin"][data-plugin="${PACKAGE_PLUGIN_ID}"]`;
    await page.click(group + " [data-tab-close]");
    await page.wait(`!document.querySelector('${group}') && !document.querySelector('[data-work-surface="${source}"] iframe')`);
    await page.evaluate(`document.querySelector('${tile} [data-work-surface-open]').click()`);
    await child.waitFor("!document.body.hidden && document.querySelector('[data-note-source]')?.checkVisibility()");
    assert.deepEqual(await child.evaluate(backgrounds), ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);
    await page.wait("!document.querySelector('[data-tab-panes] [data-work-surface]:not([hidden]) > [data-ui-client-ring]')");
    // A new frame holds it, shown with the note it was asked for.
    const shown = "!document.body.hidden && document.querySelector('[data-source-note=shore]')?.checkVisibility()";
    await child.click("[data-note-source]");
    await preview.waitFor(shown);
    await page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await page.command("Page.navigate", { url: project + "?openPlugin=" + alias });
    await child.waitFor("innerWidth <= 390 && document.querySelector('[data-note-source]') && !document.body.hidden");
    await child.click("[data-note-source]");
    await preview.waitFor(shown);

    await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true });
    await page.wait("!(" + tileExists + ")");
  } finally { await browser.close(); }
});

test("a settings-only package draws its own query in the frame and loses the open grant when disabled", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  await h.install(settingsOnlyPlugin(PACKAGE_PLUGIN_ID));
  const server = await serveTestHost(t, { home: h.home, host: h.host });
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  try {
    const page = await browser.page();
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const frame = await pluginFrameBrowser(t, driver, PACKAGE_PLUGIN_ID, undefined,
      `[data-settings-surface="${PACKAGE_PLUGIN_ID}"] iframe[data-plugin-frame]`);
    const url = server.origin + "/settings/" + PACKAGE_PLUGIN_ID + "?project=" + encodeURIComponent(h.reference.project_id);
    await page.command("Page.navigate", { url });
    const button = "button[data-mode=strict]";
    await frame.waitFor("document.querySelector('button[data-mode=strict]')?.textContent === 'external-live-ok'");
    assert.equal(await page.evaluate("document.querySelector('button[data-mode=strict]')"), null);
    await frame.click(button);
    await frame.waitFor("document.querySelector('button[data-mode=strict]').textContent.endsWith(' external-live-ok')");
    const selector = `[data-settings-surface="${PACKAGE_PLUGIN_ID}"][data-plugin-page]`;
    const pageId = await page.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).dataset.pluginPage`);
    assert.ok(pageId);
    const action = "/projects/" + encodeURIComponent(h.reference.project_id) + "/api/host/plugin-page-actions";
    const request = {
      method: "POST",
      headers: { "x-molis-plugin-page": pageId },
      body: { reference: { capability_id: "extlab.settings.snapshot", version: 1 }, input: {} },
    };
    const read = () => page.evaluate<string | number>(`window.molisWorkRequest(${JSON.stringify(action)}, ${JSON.stringify(request)}).then(data => data.badge, error => error.status)`);
    assert.equal(await read(), "external-live-ok");
    await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
    assert.equal(await read(), 403);
    await page.wait(`!document.querySelector(${JSON.stringify(selector)})`);
  } finally { await browser.close(); }
});

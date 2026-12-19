import assert from "node:assert/strict";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openTestHome } from "./fixtures/test-home.js";

test("settings modules bind once, retry sync and history reads, and reopen capabilities after a failed download", async (t) => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Settings modules");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const go = async (path: string) => {
      await page.evaluate("window.leavingSettings = true");
      await page.command("Page.navigate", { url: home.origin + path });
      await page.wait("!window.leavingSettings && document.readyState === 'complete'");
    };

    await go("/projects/" + project.project_id + "/");
    await page.wait("globalThis.molisWorkLoadCapabilities && document.querySelector('[data-automation-dialog]')");
    await page.evaluate(`(() => {
      const append = document.head.append.bind(document.head);
      globalThis.attempts = 0;
      document.head.append = (...nodes) => {
        if (nodes[0]?.src?.endsWith("/assets/molis-work-capabilities.js") && ++attempts === 1) {
          queueMicrotask(() => nodes[0].dispatchEvent(new Event("error")));
          return;
        }
        append(...nodes);
      };
      const trigger = document.querySelector("[data-automation-open]");
      globalThis.suggest = () => trigger.click();
      suggest();
      suggest();
    })()`);
    await page.wait("!document.querySelector('[data-automation-load-error]').hidden");
    assert.equal(await page.evaluate("attempts"), 1);
    await page.evaluate("suggest()");
    await page.wait(
      "document.querySelector('[data-automation-dialog]').open && document.querySelector('[data-automation-load-error]').hidden",
    );
    assert.equal(await page.evaluate("attempts"), 2);
    assert.equal(await page.evaluate("typeof molisWorkBindAuthorizationSettings"), "function");

    // The project Kit is a separate download from the capabilities script above.
    await page.command("Network.enable");
    await page.command("Network.setBlockedURLs", { urls: ["*/assets/molis-work-kit.js"] });
    await go("/projects/" + project.project_id + "/settings/kit");
    const retryKit = "[data-settings-loading][role=alert] button";
    await page.wait("document.querySelector('[data-settings-loading][role=alert] button')");
    assert.equal(await page.evaluate("typeof molisWorkBindKit"), "undefined");
    await page.command("Network.setBlockedURLs", { urls: [] });
    await page.click(retryKit);
    await page.wait("document.querySelector('[data-kit-body] .mw-item__pick')");
    await page.click("[data-kit-act=import-local]");
    await page.wait(
      "document.querySelector('[data-kit-local-import]:not([hidden]) select option[value=project_directory]')",
    );

    await go("/projects/" + project.project_id + "/settings/guidance");
    await page.wait("document.querySelector('[data-guidance-editor]')?.dataset.bound");
    const newEntry = "[data-guidance-new][data-guidance-kind]";
    await page.click(newEntry);
    await page.wait("document.activeElement?.matches('[data-guidance-form] [name=content]')");
    await page.command("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
    await page.command("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
    await page.wait("document.querySelector('[data-guidance-editor]').hidden");
    assert.equal(
      await page.evaluate(
        "document.activeElement === document.querySelector('[data-guidance-new][data-guidance-kind]')",
      ),
      true,
    );

    // D-16: the host toast restores the actual prompt that was edited.
    await go("/settings/prompts");
    await page.click("[data-prompt-body] [data-prompt-edit]");
    const key = await page.evaluate<string>("document.querySelector('.prompt-editor').closest('[data-key]').dataset.key");
    const readPrompt = async () => (await home.web.get<{ prompt: { body: string } }>(
      "/api/agent-definitions/prompt?key=" + encodeURIComponent(key),
    )).prompt.body;
    const original = await readPrompt();
    const editNote = `document.querySelector('.prompt-editor > [role="note"]')`;
    assert.equal(await page.evaluate(`${editNote}?.hidden`), true);
    const edited = "Summarize this project in two sentences.\n\nUse a single paragraph.";
    await page.fill(".prompt-editor textarea", edited);
    assert.ok(await page.evaluate(`${editNote}?.checkVisibility() && ${editNote}.textContent === t.text("workbench.settings-prompts.permission-unchanged-note")`));
    await page.click(".prompt-editor-actions .mw-btn--primary");
    const undo = ".mw-toast.is-visible [data-toast-action]";
    await page.wait(`document.querySelector('${undo}')`);
    assert.equal(await readPrompt(), edited);
    await page.click(undo);
    await page.wait("document.querySelector('.mw-toast.is-visible')?.textContent === t.text('common.control.undo')");
    assert.equal(await readPrompt(), original);

    await go("/settings/sync");
    await page.wait("document.querySelector('[data-sync-settings]') && performance.getEntriesByName(new URL('/assets/molis-work-settings-sync.js', location.href).href).length > 0");
    // Re-enter the same page with a controlled remote service. Leave the real loader, renderer,
    // subscription and dialogs in place. A second bind while loading must not start a second read.
    await page.evaluate(`(() => {
      const original = document.querySelector("[data-sync-settings]");
      const root = original.cloneNode(true);
      original.replaceWith(root);
      const selection = { plugin_uuid: "notes", collection_id: "items" };
      const request = globalThis.molisWorkRequest;
      globalThis.reads = { status: 0, history: 0 };
      globalThis.molisWorkRequest = Object.assign(async (path, options) => {
        if (path === "/api/sync") {
          if (++reads.status === 1) throw Error("status offline");
          return { available: true, device: { automatic: false }, policy: { spaceId: "s", revision: 1, selections: [selection] },
            progress: { selected: 1 }, unavailable: [], collections: [{ selection, title: "Notes", group: "plugins",
              pending: 0, decisionCount: 0, waitingCount: 0, conflicts: [] }] };
        }
        if (path.startsWith("/api/sync/history/keys?")) {
          if (++reads.history === 1) throw Object.assign(Error("history offline"), { recovery: "retry" });
          return { items: [{ key: "retained note" }], more: false };
        }
        return request(path, options);
      }, request);
      for (let i = 0; i < 2; i++) document.dispatchEvent(new CustomEvent("molis-work:settings-embed", {detail: {root}}));
    })()`);
    await page.wait("document.querySelector('[data-sync-error]').textContent === 'status offline'");
    await page.click("[data-sync-retry]");
    await page.wait(
      "document.querySelector('[data-sync-history] button') && document.querySelector('[data-sync-retry]').hidden",
    );
    await page.click("[data-sync-history] summary");
    await page.click("[data-sync-history] button");
    await page.wait("document.querySelector('[data-sync-history-problem]')?.firstChild?.textContent.trim() === 'history offline'");
    assert.equal(await page.evaluate("document.querySelectorAll('[data-sync-dialog] .mw-form__body button').length"), 1);
    await page.click("[data-sync-history-problem] [data-molis-failure-step=retry]");
    await page.wait("document.querySelector('[data-sync-dialog] code')?.textContent === 'retained note'");
    assert.deepEqual(await page.evaluate("reads"), { status: 2, history: 2 });

    await go("/settings/authorizations");
    await page.wait(
      "document.querySelector('[data-authorization-settings]')?.dataset.bound && !document.querySelector('[data-authorization-list]').hasAttribute('aria-busy')",
    );
    const loads = await page.evaluate(`(() => {
      const root = document.querySelector("[data-authorization-settings]");
      const request = globalThis.molisWorkRequest;
      let count = 0;
      globalThis.molisWorkRequest = Object.assign((path, options) => {
        if (path.startsWith("/api/settings/authorizations")) count++;
        return request(path, options);
      }, request);
      molisWorkBindAuthorizationSettings(root);
      molisWorkBindAuthorizationSettings(root);
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      return count;
    })()`);
    assert.equal(loads, 1);
  } finally {
    await browser.close();
  }
});

test("an idle settings overview needs neither a plugin module nor a grant, then a project opens a real editor", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const owner = builtinPluginUuid("coding");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const surface = `[data-settings-surface="${owner}"]`;
    const frame = await pluginFrameBrowser(t, driver, owner, undefined, surface + " iframe[data-plugin-frame]");
    const loaded: string[] = [];
    await page.command("Network.enable");
    browser.on("Network.requestWillBeSent", event => {
      const path = new URL((event.request as { url: string }).url).pathname;
      if (path.endsWith("/api/host/plugin-pages") || path.endsWith(".mjs")) loaded.push(path);
    });
    const url = home.origin + "/settings/" + owner;
    await page.command("Page.navigate", { url });
    await frame.waitFor("document.querySelector('h1')?.textContent.includes('Coding') && !document.body.hidden");
    assert.ok(await frame.evaluate("document.querySelectorAll('.mw-settings-section').length >= 2"));
    const words = pageText("zh", "coding");
    const hints = await frame.evaluate<Record<string, string>>(`Object.fromEntries(Array.from(
      document.querySelectorAll('.mw-setting-row__copy'), row => [row.querySelector('strong').textContent, row.querySelector('span')?.textContent]))`);
    assert.equal(hints[words("coding.role.builder")], words("coding.settings.execution.command"));
    assert.equal(hints[words("coding.role.writer")], words("coding.settings.execution.text-edit"));
    assert.equal(hints[words("coding.role.reader")], words("coding.settings.execution.read-only"));
    assert.equal(await frame.evaluate("!!document.querySelector('form, [data-coding-mcp-settings]')"), false);
    const grant = `document.querySelector('${surface}')?.dataset.pluginPage`;
    assert.equal(await page.evaluate(`!!${grant}`), false);
    assert.deepEqual(loaded, []);
    const project = await home.createProject("A <em>literal</em> project", [owner]);
    await page.command("Page.navigate", { url: url + "?project=" + encodeURIComponent(project.project_id) });
    await frame.waitFor("document.querySelector('[data-coding-mcp-settings] input[name=label]')?.checkVisibility()");
    assert.ok(await page.evaluate(grant));
    // A running plugin's settings page is framed from its package: its own sheet is the package's `client.css` (129-6 ④a).
    const ownSheet = `[...document.styleSheets].some(sheet => sheet.href && new URL(sheet.href).pathname.endsWith('/plugins/${owner}/client.css'))`;
    assert.equal(await frame.evaluate(ownSheet), true);
    assert.equal(await page.evaluate(ownSheet), false);
    assert.equal(await frame.evaluate("!!document.querySelector('[data-coding-project-line] em')"), false);
    assert.ok(await frame.evaluate("document.querySelector('[data-coding-project-line]').textContent.includes('<em>literal</em>')"));
    assert.equal(await frame.evaluate("getComputedStyle(document.querySelector('[data-ui-client-root]')).backgroundColor"), "rgba(0, 0, 0, 0)");
    await frame.click("[data-coding-mcp-settings] input[name=label]");
    await page.command("Input.insertText", { text: "Example" });
    assert.equal(await frame.evaluate("document.activeElement.value"), "Example");
  } finally { await browser.close(); }
});

test("a plugin page can change the selected settings project inside the workbench", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const owner = builtinPluginUuid("coding");
  const first = await home.createProject("Violet", [owner]);
  const other = await home.createProject("Marigold", [owner]);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const surface = `[data-settings-surface="${owner}"]`;
    const frame = await pluginFrameBrowser(t, driver, owner, undefined, surface + " iframe[data-plugin-frame]");
    const projectLine = "document.querySelector('[data-coding-project-line]')?.innerText";
    // The link replaces its own frame. Wait for the destination, since the source document is gone after release.
    const follow = async (selector: string) => {
      const point = { ...await frame.point(selector), button: "left", clickCount: 1 };
      await page.command("Input.dispatchMouseEvent", { type: "mousePressed", ...point });
      await page.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point });
    };
    const settings = "/settings/" + owner;
    const prefix = "/projects/" + first.project_id + "/";
    await page.command("Page.navigate", { url: home.origin + prefix + "?settingsPath=" + encodeURIComponent(settings) });
    await frame.waitFor(`${projectLine}?.includes("Violet")`);
    await follow(`[data-coding-mcp-settings] a[href="${settings}"]`);
    const choice = `a[href="${settings}?project=${encodeURIComponent(other.project_id)}"]`;
    await frame.waitFor(`document.querySelector('${choice}')?.checkVisibility()`);
    await follow(choice);
    await frame.waitFor(`${projectLine}?.includes("Marigold")`);
    assert.equal(await page.evaluate("location.pathname"), prefix);
  } finally { await browser.close(); }
});

test("RAC-763 RAC-768 Shelf settings load their sheet only in their frame, directly and in a project", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Shelf settings");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    await page.command("Page.enable");
    const surface = `[data-settings-surface="${SHELF_PLUGIN_ID}"]`;
    const frame = await pluginFrameBrowser(t, driver, SHELF_PLUGIN_ID, undefined, surface + " iframe[data-plugin-frame]");
    const sheet = `[...document.styleSheets].some(sheet => sheet.href?.endsWith('/assets/molis-work-plugins/${SHELF_PLUGIN_ID}.css'))`;
    const wheel = "document.querySelector('[data-shelf-drop-wheel]')";
    const visit = async (prefix: string) => {
      const loaded = browser.event("Page.loadEventFired");
      await page.command("Page.navigate", { url: home.origin + prefix + "/settings/" + SHELF_PLUGIN_ID });
      await loaded;
      await frame.waitFor(wheel + " && !document.body.hidden");
      await frame.clientReady();
      assert.equal(await frame.evaluate(sheet), true);
      const scripts = await frame.evaluate<string[]>("performance.getEntriesByType('resource').map(r => new URL(r.name).pathname)");
      assert.ok(scripts.includes(`/assets/molis-work-plugins/${SHELF_PLUGIN_ID}.js`));
      assert.ok(!scripts.includes("/desktop/pty-client.js"), "RAC-716 Shelf does not preload the terminal renderer");
      assert.equal(await page.evaluate(sheet), false);
      return frame.evaluate<boolean>(wheel + ".checked");
    };
    const before = await visit("");
    await frame.click("[data-shelf-drop-wheel]");
    await frame.waitFor(wheel + ".checked !== " + before + " && !" + wheel + ".disabled");
    assert.equal(await visit("/projects/" + project.project_id), !before);
  } finally { await browser.close(); }
});

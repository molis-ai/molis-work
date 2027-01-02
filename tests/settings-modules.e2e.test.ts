import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { linkOutputFolder } from "./fixtures/project-terminal.js";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openTestHome } from "./fixtures/test-home.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import {
  balance, billing, first, input, ledger, loadingSession, managed, measurePanel, next, overview,
  payload, plans, reportSamples, type LoadingSession, type Sample,
} from "./fixtures/settings-loading-performance.js";

test("standalone subscription opens sign-in from its own login notice", async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: home.origin + "/settings/subscription" });
  const login = "[data-subscription-settings] [data-unified-account-link]";
  await page.wait(`document.querySelector('${login}')?.checkVisibility()`);
  await page.click(login);
  await page.wait("document.querySelector('.mw-dialog.account-dialog')?.checkVisibility()");
  assert.equal(await page.evaluate("location.pathname"), "/settings/subscription");
});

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
    await page.wait("document.querySelector('[data-kit-body] .kit-row')");
    await page.click("[popovertarget=kit-import-menu]");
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
    await page.click("[data-prompt-body] [data-prompt-open]");
    await page.wait("!!document.querySelector('.prompt-editor .mw-prose')?.innerText");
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
        if (path === "/api/sync/policy") {
          globalThis.savedSync = options.body.selections;
          return { ...await globalThis.molisWorkRequest("/api/sync", {}), policy: { ...options.body, revision: 2 } };
        }
        if (path === "/api/sync") {
          if (globalThis.syncUnavailable) return globalThis.syncUnavailable;
          if (globalThis.recoveryRequests) recoveryRequests.push([path, options.method]);
          if (++reads.status === 1) throw Error("status offline");
          return { available: true, device: { automatic: false }, policy: { spaceId: "s", revision: 1, selections: [selection] },
            progress: { selected: 1 }, unavailable: [], collections: [{ selection, title: "Notes", group: "plugins",
              pending: 0, decisionCount: 0, waitingCount: 0, conflicts: [], partitions: [{ id: "a", title: "A" }, { id: "b", title: "B" }] }] };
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

    // Revisit after a status change. Only local and expired sessions have an account action.
    await page.evaluate("document.querySelector('[data-sync-dialog][open]')?.close()");
    const status = "document.querySelector('[data-sync-status]')";
    const account = "document.querySelector('[data-sync-account]')";
    const unavailable = async (reason: string, state: { localAction?: "sign-in" | "switch-space"; expired?: true }) => {
      await page.evaluate(`(() => {
        globalThis.syncUnavailable = ${JSON.stringify({ available: false, reason, ...state })};
        const root = document.querySelector("[data-sync-settings]");
        document.dispatchEvent(new CustomEvent("molis-work:settings-embed", { detail: { root } }));
      })()`);
      await page.wait(`${status}.textContent === ${JSON.stringify(reason)}`);
    };
    await unavailable("Local space", { localAction: "sign-in" });
    await page.click("[data-sync-account] [data-unified-account-link]");
    await page.wait("document.querySelector('.mw-dialog.account-dialog')?.checkVisibility()");
    await page.evaluate("document.querySelector('.mw-dialog.account-dialog').close()");
    await unavailable("Signed in on this device", { localAction: "switch-space" });
    assert.equal(await page.evaluate(`${account}.querySelector('[data-personal-action=spaces]')?.checkVisibility()`), true);
    await unavailable("Session expired", { expired: true });
    assert.equal(await page.evaluate(`${account}.querySelector('[data-personal-action=login]')?.checkVisibility()`), true);
    await unavailable("Service offline", {});
    assert.equal(await page.evaluate(`${account}.querySelector('button')`), null);
    assert.equal(await page.evaluate("document.querySelector('[data-sync-retry]').checkVisibility()"), true);
    await page.evaluate("globalThis.recoveryRequests = []; delete globalThis.syncUnavailable");
    await page.click("[data-sync-retry]");
    await page.wait("!document.querySelector('[data-sync-form]').hidden && document.querySelector('[data-sync-retry]').hidden");
    assert.deepEqual(await page.evaluate("recoveryRequests"), [["/api/sync", "GET"]]);
    assert.equal(await page.evaluate("document.querySelector('[data-sync-fields] [data-collection]').checkVisibility()"), true);

    assert.deepEqual(await page.evaluate(`[
      document.querySelector('[data-sync-count]').textContent,
      document.querySelector('[data-sync-conflicts]').offsetHeight,
      document.querySelector('[data-sync-draft]').checkVisibility(),
      document.querySelector('[data-sync-copy-row]').checkVisibility(),
      document.querySelectorAll('[data-sync-settings] .mw-btn--primary').length
    ]`), ["", 0, false, false, 1]);
    const toggle = "[data-sync-fields] label";
    await page.click(toggle);
    await page.wait("document.querySelector('[data-sync-draft] button').checkVisibility()");
    await page.click(toggle);
    assert.equal(await page.evaluate("document.querySelector('[data-sync-draft]').hidden"), true);
    await page.click(toggle);
    await page.click("[data-sync-draft] button");
    await page.wait("globalThis.savedSync && document.querySelector('[data-sync-draft]').hidden");
    assert.deepEqual(await page.evaluate("savedSync"), []);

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

    // A shared default folder has one confirmation and a location to take away, never a choice to delete the files.
    const other = await home.createProject("Sales");
    const folder = join(await realpath(home.home), "outputs", project.project_id);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "plan.md"), "Friday");
    await home.withCatalog({ homeDirectory: home.home }, catalog => linkOutputFolder(catalog, other.project_id, folder));
    await go("/projects/" + project.project_id + "/settings/general");
    await page.wait("document.querySelector('[data-project-delete-dialog]')?.dataset.bound");
    await page.click("[data-project-delete-open]");
    await page.wait("document.querySelector('[data-project-delete-dialog][open]')?.innerText.includes(t.text('workbench.project-settings.delete-project-shared'))");
    assert.equal(await page.evaluate("document.querySelector('[data-project-delete-output]').checkVisibility()"), false);
    await page.click("[data-project-delete-confirm] input");
    await page.click("[data-project-delete-actions] button[type=submit]");
    await page.wait("document.querySelector('[data-project-delete-kept]')?.checkVisibility()");
    assert.equal(await page.evaluate("document.querySelector('[data-project-delete-kept-path]').textContent"), folder);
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

test("embedded model and subscription settings are interactive within the limit in every cache state", async t => {
  const browser = await ChromeHarness.start("settings-loading", { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  t.after(() => browser.close());
  const samples: Sample[] = [];
  const repetitions = 3;
  for (const layout of ["panel600", "touch390"] as const) {
    for (const entry of ["cold", "script-only"] as const) {
      for (let i = 1; i <= repetitions; i++) {
        await t.test(layout + " / " + entry + " / " + i, async child => {
          const session = await loadingSession(child, browser, layout);
          const { page, advance, paths } = session;
          if (entry === "script-only") {
            await page.evaluate("Promise.all([molisWorkBindModelSettings.prepare(), molisWorkBindSubscriptionSettings.prepare()])");
            for (const section of ["models", "subscription"]) {
              assert.equal(paths().filter(path => path === "/assets/molis-work-settings-" + section + ".js").length, 1);
            }
            assert.ok(!paths().some(path => path.startsWith("/settings/")));
          }
          for (const scenario of entry === "cold" ? ["cold", "reuse", "expired"] as const : ["script-only"] as const) {
            if (scenario === "expired") await advance(16_000);
            for (const section of ["models", "subscription"] as const) {
              await measurePanel(child, session, samples, layout, i, scenario, section);
            }
          }
          // Independent trusted input after timing. The delegated filter replaces
          // its header and must restore keyboard focus on the corresponding pill.
          await input(page, "[data-subscription-settings] [data-type=CHAT]", layout === "touch390");
          await page.wait("document.querySelector('[data-type=CHAT]').ariaPressed === 'true'");
          if (layout === "panel600") assert.ok(await page.evaluate("document.activeElement.matches('[data-type=CHAT]')"));
        });
      }
    }
  }
  // Keep the slow samples. A failed threshold must not suppress later runs.
  reportSamples(t, samples, repetitions);
});

const modelRoot = "[data-work-surface=settings] [data-model-settings]";
const subRoot = "[data-work-surface=settings] [data-subscription-settings]";
const count = (session: LoadingSession, path: string) => session.paths().filter(p => p === path).length;

async function completeSubscription(session: LoadingSession, version: number, owner = "alice") {
  const data = payload(version, owner);
  await session.wait(...first);
  assert.deepEqual(session.pending(), [...first].sort());
  for (const path of [overview, ledger, balance, plans] as const) session.finish(path, data[path]);
  await session.wait(next);
  await session.page.wait(`document.querySelector('details[data-id=first${version}]')`);
  session.finish(next, data[next]);
  await session.page.wait(`document.querySelector('details[data-id=last${version}]') &&
    document.querySelector('.sub-hero-title h2')?.textContent === '${owner}-${version}' &&
    document.querySelector('[data-balance] strong')?.textContent === '${10 + version}' &&
    !document.querySelector('[data-do=plans]')?.disabled && document.querySelector('.sub-hero-price')`);
}

test("settings navigation, interrupted reads and confirmed recipients use the live workbench", async t => {
  const chrome = await ChromeHarness.start("settings-return", { executable: requiredHeadlessTestBrowser() });
  assert.ok(chrome);
  t.after(() => chrome.close());

  for (const section of ["models", "subscription"] as const) {
    await t.test("standalone " + section + " without a project", async child => {
      const home = await openTestHome(child);
      const context = await chrome.context();
      child.after(() => context.close());
      const page = await context.page();
      const path = "/settings/" + section;
      await page.command("Page.navigate", { url: home.origin + path });
      await page.wait("document.readyState === 'complete' && document.querySelector('.settings-shell nav')");
      assert.equal(await page.evaluate("location.pathname"), path);
      const selector = section === "models" ? "[data-model-add-provider]" : ".sub-state-box [data-do=refresh]";
      await page.wait(`document.querySelector('${selector}')?.checkVisibility()`);
      const timing = await page.evaluate(`(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        return { responseMs:nav.responseEnd, loadMs:nav.loadEventEnd, observedControlMs:performance.now() };
      })()`);
      child.diagnostic("SETTINGS_STANDALONE " + JSON.stringify({ section, timing }));
      await page.click(selector);
      if (section === "models") await page.wait("document.querySelector('[data-model-draft]')");
      else await page.wait(`performance.getEntriesByName(location.origin + '${billing + overview}?fresh=1').length === 1`);
    });

    await t.test("top-level " + section + " navigation includes its workbench redirect", async child => {
      const session = await loadingSession(child, chrome, "panel600");
      const { page, home, destination } = session;
      await page.evaluate("window.oldDocument = true");
      await page.command("Page.navigate", { url: home.origin + "/settings/" + section });
      const selector = section === "models" ? modelRoot + " .model-settings-head [data-model-choose]" : subRoot + " [data-type=CHAT]";
      await page.wait(`!window.oldDocument && document.readyState === 'complete' && document.querySelector('${selector}')?.checkVisibility()`);
      assert.equal(await page.evaluate("location.pathname"), destination);
      await input(page, selector, false);
      await page.wait(section === "models" ? "document.activeElement.matches('[data-model-template]')" :
        "document.querySelector('[data-type=CHAT]').ariaPressed === 'true'");
      const timing = await page.evaluate(`(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        return { redirects:nav.redirectCount, responseMs:nav.responseEnd, loadMs:nav.loadEventEnd,
          observedInteractionMs:performance.now() };
      })()`);
      child.diagnostic("SETTINGS_DIRECT " + JSON.stringify({ section, timing }));
      if (section === "models") {
        await session.wait("status", managed);
        session.finish("status", payload(1).status);
        await page.wait("document.querySelector('[data-managed-available]')?.textContent.includes('1.25')");
      } else {
        await page.evaluate("document.querySelector('[data-type=ALL]').click()");
        await completeSubscription(session, 1);
      }
    });
  }

  await t.test("retry a failed HTML load, resume both panels and keep a draft through a late refresh", async child => {
    const session = await loadingSession(child, chrome, "panel600");
    const { page, wait, open, finish, paths } = session;
    await page.command("Network.enable");
    await page.command("Network.setBlockedURLs", { urls: ["*/settings/models?*"] });
    await open("models");
    const retry = "[data-work-surface=settings] [data-settings-loading][role=alert] button";
    await page.wait(`document.querySelector('${retry}')?.checkVisibility()`);
    await page.command("Network.setBlockedURLs", { urls: [] });
    await page.click(retry);
    await wait("status", managed);
    await page.click(modelRoot + " [data-managed-subscribe]");
    await wait(...first);
    await page.wait(`!document.querySelector('${modelRoot}')`);
    finish("status", payload(1).status);
    await page.wait(`decoded.includes('${managed}')`);
    await open("models");
    await page.wait("document.querySelector('[data-managed-available]')?.textContent.includes('1.25')");
    assert.equal(count(session, managed), 2);
    assert.equal(count(session, "status"), 1);

    // Finish the interrupted first round while the subscription node is detached.
    const data = payload(1);
    for (const path of [overview, balance, ledger, plans] as const) finish(path, data[path]);
    await page.wait(`${JSON.stringify(first)}.every(path => decoded.includes('${billing}' + path))`);
    await page.click(modelRoot + " [data-managed-subscribe]");
    await wait(next);
    finish(next, data[next]);
    await page.wait("document.querySelector('details[data-id=last1]')");
    for (const path of first) {
      assert.equal(count(session, billing + path), 2);
      assert.equal(count(session, path), 1);
    }
    await open("models");
    await page.wait(`document.querySelector('${modelRoot}')`);
    await page.click(modelRoot + " [data-model-refresh]");
    await wait("status", managed + "?fresh=1");
    await input(page, modelRoot + " .model-settings-head [data-model-choose]", false);
    await page.wait("document.activeElement.matches('[data-model-template]')");
    await page.click(modelRoot + " [data-model-add-provider]");
    await page.wait("document.querySelector('[data-model-draft] [data-model-name]')?.checkVisibility()");
    await page.fill("[data-model-draft] [data-model-name]", "Draft  α");
    await page.evaluate("window.draftName = document.activeElement; void 0");
    finish("status", payload(2).status);
    await page.wait(`decoded.includes('${managed}?fresh=1')`);
    assert.ok(await page.evaluate("draftName === document.activeElement && draftName.value === 'Draft  α'"));
    const position = await page.evaluate<number>(`(() => {
      const body = draftName.closest('[data-settings-stage-body]');
      body.style.maxHeight = '340px';
      draftName.scrollIntoView({block:'center'});
      draftName.setSelectionRange(1,4);
      return body.scrollTop;
    })()`);
    assert.ok(position > 0);
    await open("subscription");
    await page.wait("!draftName.isConnected && document.querySelector('details[data-id=last1]')");
    await open("models");
    await page.wait("draftName.isConnected");
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert.deepEqual(await page.evaluate(`[document.activeElement === draftName, draftName.selectionStart, draftName.selectionEnd,
      draftName.closest('[data-settings-stage-body]').scrollTop]`), [true, 1, 4, position]);
    assert.equal(await page.evaluate("document.querySelector('[data-model-draft] [data-model-name]').value"), "Draft  α");
    assert.equal(count(session, "status"), 2);
    const urls = paths().filter(path => path.startsWith("/settings/")).map(path => new URL(path, session.home.origin));
    assert.deepEqual(urls.map(url => [url.pathname, url.searchParams.get("embed"), url.searchParams.get("new")]), [
      ["/settings/models", "1", null], ["/settings/subscription", "1", null],
      ["/settings/models", "1", null], ["/settings/models", "1", "1"],
    ]);
  });

  await t.test("an expired confirmation stays focused, submits once and cannot cross an account switch", async child => {
    const session = await loadingSession(child, chrome, "panel600");
    const { page, advance, open, wait, finish, account, home } = session;
    await open("subscription");
    await completeSubscription(session, 1);
    const resumeConfirmation = async () => {
      for (const action of ["plans", "YEAR", "select-0"]) await page.click(subRoot + " [data-do=" + action + "]");
      await page.evaluate(`window.intentDialog = document.querySelector('.sub-confirm');
        window.recipient = intentDialog.querySelector('.sub-confirm-plan').textContent;
        intentDialog.querySelector('[data-do=submit]').focus()`);
      await open("appearance");
      await page.wait("!intentDialog.isConnected");
      await advance(301_000);
      await open("subscription");
      await wait(...first);
      assert.ok(await page.evaluate("intentDialog.matches(':modal') && document.activeElement.matches('[data-do=submit]')"));
      await page.evaluate("document.activeElement.click()");
      assert.equal(count(session, billing + "orders"), 0);
      await completeSubscription(session, 2);
    };
    // A different service period and balance invalidate the old confirmation.
    await resumeConfirmation();
    assert.ok(await page.evaluate("!intentDialog.isConnected && !document.querySelector('.sub-confirm')"));
    assert.equal(count(session, billing + "orders"), 0);
    // The same quote may be confirmed after the refresh.
    await resumeConfirmation();
    assert.ok(await page.evaluate(`intentDialog.matches(':modal') && document.activeElement.matches('[data-do=submit]') &&
      recipient === intentDialog.querySelector('.sub-confirm-plan').textContent &&
      document.querySelector('[data-do=YEAR]').ariaPressed === 'true'`));
    await page.evaluate(`(() => {
      const send = molisWorkRequest;
      window.purchases = [];
      window.molisWorkRequest = Object.assign((path, init) => {
        if (path === '/api/settings/subscription/orders' && init?.method === 'POST') purchases.push(init.body);
        return send(path, init);
      }, send);
      const submit = document.activeElement;
      submit.click(); submit.click();
    })()`);
    const quote = [overview, balance, plans] as const;
    await wait(...quote);
    assert.deepEqual(session.pending(), [...quote].sort());
    const data = payload(2);
    for (const path of quote) {
      assert.equal(count(session, billing + path + "?fresh=1"), 1);
      assert.equal(count(session, billing + "orders"), 0);
      finish(path, data[path]);
    }
    await wait("orders");
    const purchases = await page.evaluate<Array<{key: string}>>("purchases");
    assert.equal(purchases[0].key.length, 36);
    assert.deepEqual(purchases, [{ ownerId: "alice", planId: "pro", interval: "YEAR", key: purchases[0].key }]);
    await open("appearance");
    await page.wait(`!document.querySelector('${subRoot}')`);
    const order = { product: "WORK", ownerKind: "USER", ownerId: "alice", planId: "pro", planVersion: 1,
      interval: "YEAR", status: "PAID", id: "confirmed", currency: "CNY", amountMinor: "8000", createdAt: Date.now() };
    finish("orders", order);
    await page.wait(`decoded.includes('${billing}orders')`);
    await open("subscription");
    await wait(...quote, "orders");
    for (const path of quote) assert.equal(count(session, billing + path + "?fresh=1"), 2);
    assert.equal(count(session, billing + "orders?fresh=1"), 1);
    assert.equal(await page.evaluate("purchases.length"), 1);
    finish(overview, payload(3)[overview]);
    finish("orders", { items: [order], nextCursor: null });
    await page.wait("document.querySelector('details[data-id=confirmed]') && document.querySelector('.sub-notice')");
    await page.evaluate("molisWorkAccountTransition.prepare('switch')");
    account("bob");
    for (const path of [plans, balance] as const) finish(path, payload(3)[path]);
    await page.wait(`[ 'catalog/plans', 'credits/balance' ].every(path =>
      performance.getEntriesByName(location.origin + '${billing}' + path + '?fresh=1').length === 2)`);
    assert.equal(await page.evaluate("document.querySelector('[data-balance] strong')?.textContent === '13'"), false);
    await page.command("Page.navigate", { url: home.origin + session.destination });
    await page.wait("!window.purchases && document.readyState === 'complete' && globalThis.molisWorkBindSubscriptionSettings");
    await open("subscription");
    await wait(...first);
    assert.ok(await page.evaluate("!document.querySelector('.sub-hero, .sub-confirm, [data-rows] details, .sub-notice')"));
    await completeSubscription(session, 4, "bob");
    assert.equal(count(session, billing + "orders"), 1);
    assert.deepEqual(await page.evaluate("Array.from(document.querySelectorAll('[data-rows] details'), r => r.dataset.id)"),
      ["first4", "last4"]);
  });
});

test("a late preference snapshot cannot change a confirmation or replay a write after a round trip", async t => {
  const service = await startModelStandIn("synthetic-timing-key");
  t.after(() => service.close());
  const chrome = await ChromeHarness.start("settings-preferences", { executable: requiredHeadlessTestBrowser() });
  assert.ok(chrome);
  t.after(() => chrome.close());
  const { home, page, open, wait, finish } = await loadingSession(t, chrome, "panel600", service.baseUrl);
  const preferences = "/api/settings/model-preferences";
  const saved = async (key: string) => {
    const data = await home.web.get<{values: { key: string; value: unknown }[]}>(preferences);
    return data.values.find(item => item.key === key)!.value;
  };
  const backup = (id: string) => ({ provider_id: "timing", model_id: id, confirmed_origin: service.origin });
  const confirm = '[data-model-fallback-confirm] [value="confirm"]';
  await open("models");
  await wait("status", managed);
  finish("status", payload(1).status);
  await page.wait(`document.querySelector('[data-model-fallback-choice]')?.disabled === false &&
    document.querySelector('[data-managed-available]')?.textContent.includes('1.25')`);
  await page.evaluate(`(() => {
    const request = window.molisWorkRequest;
    const field = name => document.querySelector('[data-model-' + name + '-choice]');
    const change = (node, value) => {
      node.value = value;
      if (node.value !== value || node.disabled) throw Error('Cannot select ' + value);
      node.dispatchEvent(new Event('change', {bubbles:true}));
    };
    const state = window.choices = {
      field, select: (name, id) => change(field(name), id ? JSON.stringify(['timing', id]) : ''),
      writes: [], snapshots: [], notices: [], send: Promise.withResolvers(), receipt: Promise.withResolvers(),
      late: Promise.withResolvers(), current: Promise.withResolvers(), second: Promise.withResolvers(),
    };
    window.molisToast = (message, options) => {
      if (options?.undo) { state.notices.push(message); state.undo = options.undo; }
    };
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path !== '${preferences}') return request(path, init);
      if (!init?.body) {
        const result = await request(path, init);
        const n = state.snapshots.push(result.values.find(item => item.key === 'model.fallback_selection').value);
        if (n === 1) { await state.late.promise; state.delivered = true; }
        if (n === 2) await state.current.promise;
        return result;
      }
      const n = state.writes.push([init.body.key, init.body.change.set]);
      if (n === 1) await state.send.promise;
      const result = await request(path, init);
      if (n === 1) { state.committed = true; await state.receipt.promise; }
      if (n === 2) { state.secondCommitted = true; await state.second.promise; }
      return result;
    }, request);
    state.select('fallback', 'two');
  })()`);
  assert.equal(await page.evaluate("choices.field('fallback').disabled"), true);
  await page.click(confirm);
  await page.wait("choices.writes.length === 1");
  assert.equal(await page.evaluate("choices.field('fallback').disabled"), true);
  await page.click(modelRoot + " [data-model-refresh]");
  await wait("status", managed + "?fresh=1");
  await page.wait("choices.snapshots.length === 1 && choices.field('fallback').disabled");
  assert.deepEqual(await saved("model.fallback_selection"), {});
  await page.evaluate("choices.send.resolve()");
  await page.wait("choices.committed");
  assert.deepEqual(await saved("model.fallback_selection"), backup("two"));
  await page.evaluate("choices.receipt.resolve()");
  await page.wait("choices.snapshots.length === 2");
  assert.deepEqual(await page.evaluate("choices.snapshots"), [{}, backup("two")]);
  await page.evaluate("choices.current.resolve()");
  await page.wait("!choices.field('fallback').disabled && choices.field('fallback').value === JSON.stringify(['timing','two'])");
  await page.evaluate("choices.select('fallback', 'three'); choices.late.resolve()");
  await page.wait("choices.delivered && document.querySelector('[data-model-fallback-confirm]:modal')");
  assert.deepEqual(await page.evaluate(`[
    choices.field('fallback').value, document.querySelector('[data-model-fallback-receiver]').textContent,
    document.querySelector('[data-model-fallback-backup-name]').textContent === choices.field('fallback').selectedOptions[0].textContent
  ]`), [JSON.stringify(["timing", "three"]), "Local provider · " + service.origin, true]);
  await page.click(confirm);
  await page.wait("choices.secondCommitted");
  finish("status", payload(2).status);
  await page.wait("document.querySelector('[data-managed-available]').textContent.includes('2.25')");
  await open("appearance");
  await page.wait("!choices.field('fallback')");
  await page.evaluate("choices.second.resolve()");
  await open("models");
  await page.wait("choices.field('fallback')?.disabled === false");
  assert.deepEqual(await saved("model.fallback_selection"), backup("three"));
  assert.deepEqual(await page.evaluate("[choices.writes, choices.snapshots.length, choices.field('fallback').value]"),
    [[["model.fallback_selection", backup("two")], ["model.fallback_selection", backup("three")]], 2, JSON.stringify(["timing", "three"])]);
  const before = await saved("model.default_selection");
  await page.evaluate(`(() => {
    const pick = document.querySelector('[data-judgment-pick]');
    pick.value = 'typesafe';
    pick.dispatchEvent(new Event('change', {bubbles:true}));
    const key = choices.key = document.querySelector('[data-judgment-key] input');
    key.value = 'unsubmitted';
    key.dispatchEvent(new Event('input',{bubbles:true}));
    choices.select('default','three');
  })()`);
  await page.wait("choices.notices.length === 1 && choices.field('fallback')?.disabled === false");
  assert.deepEqual(await saved("model.default_selection"), { provider_id: "timing", model_id: "three" });
  assert.equal(await page.evaluate("choices.field('fallback').value"), "");
  await page.evaluate("choices.undo()");
  await page.wait("choices.writes.length === 4 && choices.field('fallback')?.value === JSON.stringify(['timing','three'])");
  assert.deepEqual(await saved("model.default_selection"), before);
  assert.deepEqual(await page.evaluate(`[choices.writes.slice(2), choices.notices.length, choices.key === document.activeElement,
    choices.key.value, document.querySelector('[data-judgment-pick]').value, choices.field('default').value]`),
    [[["model.default_selection", { provider_id: "timing", model_id: "three" }], ["model.default_selection", before]],
      1, true, "unsubmitted", "typesafe", JSON.stringify(["timing", "one"])]);
});

test("settings keep the latest preference, draft and unique billing rows across delayed replies", async t => {
  const chrome = await ChromeHarness.start("settings-receipts", { executable: requiredHeadlessTestBrowser() });
  assert.ok(chrome);
  t.after(() => chrome.close());
  const service = await startModelStandIn("synthetic-timing-key");
  t.after(() => service.close());
  for (const use of ["default", "image"]) {
    await t.test(use + " ignores a superseded receipt and rolls back to the effective model on failed reads", async child => {
      const { home, page, open, wait, finish } = await loadingSession(child, chrome, "panel600", service.baseUrl);
      const provider = use === "image" ? "pictures" : "timing";
      await home.web.post("/api/settings/models/pictures", {
        display_name: "Pictures", base_url: "https://pictures.example.test/v1", api_format: "openai-images",
        enabled: true, api_key: "synthetic-image-key", check_connection: false,
        models: ["one", "two", "three"].map(model_id => ({ model_id, enabled: true })),
      });
      const key = "model." + use + "_selection";
      const saved = async () => (await home.web.get<{ values: {key:string; value:unknown}[] }>("/api/settings/model-preferences"))
        .values.find(item => item.key === key)!.value;
      const value = (model_id: string) => ({ provider_id: provider, model_id });
      await open("models");
      await wait("status", managed);
      finish("status", payload(1).status);
      await page.wait("document.querySelector('[data-managed-available]')?.textContent.includes('1.25')");
      await page.evaluate(`(() => {
        const send = window.molisWorkRequest;
        const field = () => document.querySelector('[data-model-${use}-choice]');
        const state = window.race = {
          field, realToast: window.molisToast, value: () => JSON.parse(field().value)[1], writes: [], notices: [], gate: Promise.withResolvers(),
          pages: 0, finished: 0,
          stopRead(name) { this.nextRead = this[name] = Promise.withResolvers(); },
          stopWrite(n) { this.firstSend = this.send; this.before = Promise.withResolvers(); this.block = n; this.send = this.before; },
          stopReceipt(n) { this.after = Promise.withResolvers(); this.hold = n; this.gate = this.after; },
          pause() {
            this.gate = Promise.withResolvers();
            this.send = Promise.withResolvers();
            this.block = this.hold = this.writes.length + 1;
            this.startNotices = this.notices.length;
            this.refuse = this.offline = this.missed = this.sending = this.released = this.committed = false;
          },
          release() { this.atRelease = this.pages; this.gate.resolve(); },
          pick(id) {
            const node = field();
            node.value = JSON.stringify(['${provider}',id]);
            if (node.disabled || !node.value) throw Error('Unavailable ' + id);
            node.dispatchEvent(new Event('change',{bubbles:true}));
          }
        };
        window.molisToast = (message, options) => {
          if (options?.undo) { state.notices.push(message); state.undo = options.undo; }
        };
        window.molisWorkRequest = Object.assign(async (path, init) => {
          if (path.startsWith('/settings/models?')) {
            ++state.pages;
            try {
              if (state.offline) { state.missed = true; throw Error('offline'); }
              const html = await send(path, init);
              if (state.holdPage) {
                state.holdPage = false;
                state.taken = true;
                await state.html.promise;
                if (state.drop) throw Error('failed refresh');
              }
              return html;
            } finally { ++state.finished; }
          }
          if (path === '/api/settings/model-preferences' && !init?.body) {
            const barrier = state.deferAt && --state.deferAt === 0 ? state.deferred : state.nextRead;
            state.nextRead = null;
            if (state.unreadable) { state.failedRead = true; throw Error('preference offline'); }
            const result = await send(path,init);
            if (barrier) {
              barrier.snapshot = result.values.find(row => row.key === '${key}').value;
              await barrier.promise;
              barrier.done = true;
              if (barrier.rejectRead) throw Error('late read failure');
            }
            return result;
          }
          if (init?.body?.key === 'model.fallback_selection') state.fallbackPost = init.body.change;
          if (init?.body?.key !== '${key}') return send(path, init);
          const n = state.writes.push(init.body.change.set);
          if (state.block === n) {
            state.sending = true;
            state.signal = init.signal;
            await state.send.promise;
          }
          if (state.refuse) {
            if (state.pauseRefusal) state.stopRead('recovery');
            if (state.failRecovery) state.unreadable = true;
            throw Object.assign(Error('refused'),{status:400,code:'settings.invalid'});
          }
          const result = await send(path,init);
          if (state.dropCalibration) state.unreadable = true;
          if (state.pauseSuccess) state.stopRead('calibration');
          if (state.hold === n) { state.committed = true; await state.gate.promise; state.released = true; }
          return result;
        }, send);
      })()`);
      assert.equal(await page.evaluate("race.value()"), "one");
      const before = await saved();
      await page.evaluate("race.field().focus(); race.pick('three')");
      await page.wait("race.notices.length === 1 && race.value() === 'three'");
      assert.equal(await page.evaluate("race.field().parentElement.querySelector('[data-mw-select-trigger]') === document.activeElement && !race.field().disabled"), true);
      await page.evaluate("race.offline = true; race.undo()");
      await page.wait("race.missed && !race.field().disabled");
      assert.deepEqual(await saved(), before);
      await page.evaluate("race.refuse = true; race.pick('two')");
      await page.wait(`!document.querySelector('[data-model-${use}-error]').hidden && !race.field().disabled`);
      assert.equal(await page.evaluate("race.value()"), "one");
      await page.evaluate("race.refuse = race.offline = false; race.hold = 4; race.pick('two')");
      await page.wait("race.committed");
      await page.click(modelRoot + " [data-model-refresh]");
      await wait("status", managed + "?fresh=1");
      finish("status", payload(2).status);
      await page.wait("race.value() === 'two' && !race.field().disabled");
      await page.evaluate("race.pick('three')");
      await page.wait("race.notices.length === 2 && race.value() === 'three'");
      await page.evaluate(`race.offline = ${use === "image"}; race.release()`);
      await page.wait("race.released && race.pages > race.atRelease && (race.missed || race.finished >= race.pages)");
      assert.deepEqual(await page.evaluate("[race.value(),race.notices.length]"), ["three", 2]);
      assert.deepEqual(await saved(), value("three"));
      await page.evaluate("race.offline = false; race.undo()");
      await page.wait("race.writes.length === 6 && race.value() === 'two' && !race.field().disabled");
      assert.deepEqual(await saved(), value("two"));
      assert.deepEqual(await page.evaluate("race.writes"), [value("three"), before, value("two"), value("two"), value("three"), value("two")]);
      // A rejected change does not supersede a successful write's undo.
      await page.evaluate("race.pick('three')");
      await page.wait("race.notices.length === 3 && !race.field().disabled");
      const refusal = `!document.querySelector('[data-model-${use}-error]').hidden && !race.field().disabled`;
      await page.evaluate("race.refuse = true; race.pick('one')");
      await page.wait(refusal);
      await page.evaluate("race.refuse = false; race.undo()");
      await page.wait("race.writes.length === 9 && race.value() === 'two' && !race.field().disabled");
      assert.deepEqual(await saved(), value("two"));

      const refresh = async (number: number) => {
        await page.click(modelRoot + " [data-model-refresh]");
        await wait("status", managed + "?fresh=1");
        finish("status", payload(number).status);
        await page.wait(`document.querySelector('[data-managed-available]').textContent.includes('${number}.25') && !race.field().disabled`);
      };
      // The manual refresh reads two before the POST starts. The only successful
      // receipt arrives last. Neither the refused choice nor an offline HTML read may hide it.
      await page.evaluate("race.pause(); race.pick('one')");
      await page.wait("race.sending");
      await refresh(3);
      await page.evaluate("race.send.resolve()");
      await page.wait("race.committed");
      await page.evaluate("race.offline = race.refuse = true; race.pick('three')");
      await page.wait(refusal);
      await page.evaluate("race.release()");
      await page.wait("race.released && race.pages > race.atRelease && race.missed");
      await page.wait(refusal);
      assert.deepEqual(await saved(), value("one"));
      assert.equal(await page.evaluate("race.value()"), "one");
      await page.evaluate("race.pick('two')");
      await page.wait(refusal);
      assert.equal(await page.evaluate("race.value()"), "one");

      // Reverse persistence: let the second POST and its UI complete first.
      await page.evaluate("race.pause(); race.pick('two')");
      await page.wait("race.sending");
      await refresh(4);
      await page.evaluate("race.pick('three')");
      await page.wait("race.notices.length > race.startNotices && race.value() === 'three' && !race.field().disabled");
      await page.evaluate("race.stale = race.undo; race.send.resolve()");
      await page.wait("race.committed");
      assert.deepEqual(await saved(), value("two"));
      await page.evaluate(`race.offline = ${use === "image"}; race.release()`);
      await page.wait("race.released && race.pages > race.atRelease && (race.missed || race.finished >= race.pages)");
      await page.wait("race.value() === 'two' && !race.field().disabled");
      await page.evaluate("race.stale()");
      assert.deepEqual(await saved(), value("two"));
      await page.evaluate("race.refuse = true; race.pick('one')");
      await page.wait(refusal);
      assert.equal(await page.evaluate("race.value()"), "two");
      assert.equal(await page.evaluate("race.writes.length"), 15);

      // A deep link disposes the old instance. Its toast cannot mutate the new one.
      await page.evaluate("race.refuse = race.offline = false; race.startNotices = race.notices.length; race.pick('one')");
      await page.wait("race.notices.length > race.startNotices && !race.field().disabled");
      await page.evaluate("race.oldUndo = race.undo; race.oldField = race.field(); void 0");
      await open("models?provider=timing");
      await page.wait("!race.oldField.isConnected && document.querySelector('[data-model-detail]')");
      await open("models");
      await page.wait("race.field()?.disabled === false && race.value() === 'one'");
      await page.evaluate("race.pause(); race.pick('three')");
      await page.wait("race.sending");
      await page.evaluate("race.send.resolve()");
      await page.wait("race.committed");
      await page.evaluate("race.oldUndo(); race.release()");
      await page.wait("race.notices.length > race.startNotices && !race.field().disabled");
      assert.deepEqual(await saved(), value("three"));
      assert.equal(await page.evaluate("race.writes.length"), 17);

      const settled = async (id: string, count: number) => {
        await page.wait(`race.value() === '${id}' && !race.field().disabled`);
        assert.deepEqual(await saved(), value(id));
        assert.equal(await page.evaluate("race.writes.length"), count);
      };
      // Hold the preflight at an old root. No POST may follow after a deep link.
      await page.evaluate("race.stopRead('pre'); race.oldField = race.field(); race.pick('two')");
      await page.wait("race.pre.snapshot");
      await open("models?provider=timing");
      await page.wait("!race.oldField.isConnected && document.querySelector('[data-model-detail]')");
      await open("models");
      await page.wait("race.field()?.disabled === false && race.value() === 'three'");
      await page.evaluate("race.startNotices = race.notices.length; race.pick('one')");
      await page.wait("race.notices.length > race.startNotices && !race.field().disabled");
      await page.evaluate("race.pre.resolve()");
      await page.wait("race.pre.done && !race.oldField.disabled");
      await settled("one", 18);

      // The selected layer can outlive its provider. A refused write must keep
      // the effective choice rendered by the host, even on subsequent attempts.
      await home.web.post("/api/settings/model-preferences", {
        key, layer: "personal", change: { set: value("removed") }, request_id: crypto.randomUUID(),
      });
      await refresh(5);
      assert.equal(await page.evaluate("race.value()"), "one");
      await page.evaluate("race.refuse = true; race.pick('two')");
      await page.wait(refusal);
      assert.equal(await page.evaluate("race.value()"), "one");
      assert.deepEqual(await saved(), value("removed"));
      await home.web.post("/api/settings/model-preferences", {
        key, layer: "personal", change: { set: {} }, request_id: crypto.randomUUID(),
      });
      await refresh(6);
      let count = 19, version = 6;
      for (const offline of [false, true]) {
        const startPair = async () => {
          await page.evaluate("race.pause(); race.pick('two')");
          await page.wait("race.sending");
          await refresh(++version);
          await page.evaluate(`race.offline = ${offline}`);
        };
        const releaseLate = async () => {
          await page.evaluate("race.release()");
          await page.wait("race.released && race.pages > race.atRelease && race.finished >= race.pages");
        };
        // Both preflights see the same state. The second actual write replaces two.
        await startPair();
        await page.evaluate("race.stopWrite(race.writes.length + 1); race.pick('three')");
        await page.wait("race.writes.length === " + (count + 2));
        await page.evaluate("race.firstSend.resolve()");
        await page.wait("race.committed");
        await page.evaluate("race.before.resolve()");
        await page.wait("race.notices.length > race.startNotices && !race.field().disabled");
        await releaseLate();
        await page.evaluate("race.undo()");
        await page.wait("race.writes.length === " + (count + 3));
        await settled("two", count += 3);
        assert.deepEqual(await page.evaluate("race.writes.at(-1)"), value("two"));

        // A refusal's recovery read is still pending when the toast is clicked.
        await page.evaluate("race.startNotices = race.notices.length; race.pick('one')");
        await page.wait("race.notices.length > race.startNotices && !race.field().disabled");
        await page.evaluate("race.recovery = null; race.refuse = race.pauseRefusal = true; race.pick('three')");
        await page.wait("race.recovery?.snapshot");
        await page.evaluate("race.refuse = race.pauseRefusal = false; race.undo(); race.recovery.resolve()");
        await page.wait("race.writes.length === " + (count + 3));
        await settled("two", count += 3);

        // Three lands first but responds last. Reject another attempt with both
        // read paths offline to exercise the durable rollback baseline.
        await startPair();
        await page.evaluate("race.stopReceipt(race.writes.length + 1); race.pick('three')");
        await page.wait("race.committed");
        await page.evaluate("race.atSend = race.pages; race.send.resolve()");
        await page.wait("race.pages > race.atSend && race.finished >= race.pages && race.value() === 'two'");
        await releaseLate();
        await settled("two", count += 2);
        assert.equal(await page.evaluate("race.notices.length === race.startNotices"), true);
        await page.evaluate("race.unreadable = true; race.pick('one')");
        await page.wait(refusal);
        await page.evaluate("race.unreadable = false");
        await settled("two", count);

        // Force both orderings of the undo verification and the older write's
        // reconciliation. Neither read may invalidate a newer stored revision.
        for (const undoFirst of [true, false]) {
          await startPair();
          await page.evaluate("race.pick('three')");
          await page.wait("race.notices.length > race.startNotices && !race.field().disabled");
          if (undoFirst) {
            await page.evaluate("race.stopRead('check'); race.checking = race.undo(); void 0");
            await page.wait("race.check.snapshot?.model_id === 'three'");
          }
          await page.evaluate("race.send.resolve()");
          await page.wait("race.committed");
          if (undoFirst) {
            await releaseLate();
            await page.evaluate("race.check.resolve(); race.checking");
            await page.wait("race.check.done");
          } else {
            await page.evaluate("race.stopRead('sync'); race.release()");
            await page.wait("race.sync.snapshot?.model_id === 'two'");
            await page.evaluate("race.checking = race.undo(); race.sync.resolve(); race.checking");
            await page.wait("race.sync.done && race.pages > race.atRelease && race.finished >= race.pages");
          }
          await settled("two", count += 2);
        }
        // Advance the stored layer between undo's GET and POST. The owner must
        // refuse the stale undo even if the other writer is in another window.
        await page.evaluate("race.startNotices = race.notices.length; race.pick('three')");
        await page.wait("race.notices.length > race.startNotices && !race.field().disabled");
        await page.evaluate("race.pause(); race.hold = 0; race.checking = race.undo(); void 0");
        await page.wait("race.sending");
        await home.web.post("/api/settings/model-preferences", {
          key, layer: "personal", change: { set: value("one") }, request_id: crypto.randomUUID(),
        });
        await page.evaluate("race.send.resolve(); race.checking");
        await page.wait(refusal);
        await settled("one", count += 2);
      }

      const writeOther = (id: string) => home.web.post("/api/settings/model-preferences", {
        key, layer: "personal", change: { set: value(id) }, request_id: crypto.randomUUID(),
      });
      const check = async (id: string, stored = id) => {
        assert.deepEqual(await page.evaluate(`[race.value(), JSON.parse([...race.field().options].find(o=>o.defaultSelected).value)[1]]`), [id, id]);
        assert.deepEqual(await saved(), stored ? value(stored) : {});
        assert.equal(await page.evaluate("race.writes.length"), count);
      };
      const choose = async (id: string) => {
        await page.evaluate(`race.startNotices = race.notices.length; race.pick('${id}')`);
        await page.wait("race.notices.length > race.startNotices && !race.field().disabled");
        count++;
        await check(id);
      };
      const leave = async () => {
        await page.evaluate("race.cached = race.field(); race.panel = race.cached.closest('[data-model-settings]'); void 0");
        await open("appearance");
        await page.wait("!race.cached.isConnected");
      };
      const back = async () => {
        await open("models");
        await page.wait("race.panel.isConnected && race.field()?.disabled === false");
      };
      // Leaving before a save has started must not leave an optimistic cached selection.
      await refresh(++version);
      await page.evaluate("race.pause(); race.stopRead('leaving'); race.pick('two')");
      await page.wait("race.leaving.snapshot");
      await leave();
      await page.evaluate("race.leaving.resolve()");
      await page.wait("race.leaving.done && !race.cached.disabled");
      assert.equal(await page.evaluate("JSON.parse(race.cached.value)[1]"), "one");
      await back();
      await check("one");

      // The old POST was already sent. The replacement panel may itself be in cache.
      for (const cached of [true, false]) {
        await page.evaluate("race.pause(); race.oldField = race.field(); race.pick('two')");
        await page.wait("race.sending");
        count++;
        await open("models?provider=timing");
        await page.wait("!race.oldField.isConnected && document.querySelector('[data-model-detail]')");
        await open("models");
        await page.wait("race.field()?.disabled === false");
        await choose("three");
        if (cached) await leave();
        await page.evaluate("race.offline = true; race.send.resolve()");
        await page.wait("race.committed");
        await page.evaluate("race.release()");
        await page.wait("race.released && !race.oldField.disabled");
        if (cached) await back();
        await page.wait("race.value() === 'two'");
        await check("two");
        await page.evaluate("race.offline = false");
      }

      // Calibration and refusal snapshots cannot undo a later manual refresh.
      for (const rejected of [false, true]) {
        await page.evaluate(`race.pause(); race.block = race.hold = 0; race.calibration = race.recovery = null;
          race.refuse = race.pauseRefusal = ${rejected}; race.pauseSuccess = ${!rejected}; race.oldField = race.field(); race.pick('one')`);
        await page.wait(rejected ? "race.recovery?.snapshot" : "race.calibration?.snapshot");
        count++;
        await writeOther(rejected ? "two" : "three");
        await refresh(++version);
        await page.evaluate("race.pauseSuccess = race.pauseRefusal = race.refuse = false; race.offline = true; (race.calibration ?? race.recovery).resolve()");
        await page.wait("(race.calibration ?? race.recovery).done && !race.oldField.disabled");
        await check(rejected ? "two" : "three");
        assert.equal(await page.evaluate("race.notices.length === race.startNotices"), true);
        await page.evaluate("race.offline = false");
      }

      // The same value at a new revision is a different choice. Stop the delayed undo.
      await choose("one");
      await choose("two");
      await page.evaluate("race.pause(); race.hold = 0; race.checking = race.undo(); void 0");
      await page.wait("race.sending");
      count++;
      await refresh(++version);
      await choose("three");
      await choose("two");
      await page.evaluate("race.send.resolve(); race.checking");
      await check("two");

      // A separate window can restore an identical value under a newer revision.
      for (const manual of [true, false]) {
        await choose("one");
        await choose("two");
        await page.evaluate("race.pause(); race.hold = 0; race.checking = race.undo(); void 0");
        await page.wait("race.sending");
        count++;
        await writeOther("three");
        await writeOther("two");
        if (manual) await refresh(++version);
        else await page.evaluate(`(() => {
          const peer = new BroadcastChannel('molis-work:model-ready');
          peer.postMessage('${key}');
          peer.close();
        })()`);
        await page.wait("race.signal.aborted");
        await page.evaluate("race.send.resolve(); race.checking");
        await check("two");
      }
      // A second window's commit can arrive before undo's first GET returns.
      await choose("one");
      await choose("two");
      await page.evaluate("race.pause(); race.stopRead('prior'); race.checking = race.undo(); void 0");
      await page.wait("race.prior.snapshot?.model_id === 'two'");
      await writeOther("three");
      await writeOther("two");
      await page.evaluate(`new Promise(resolve => {
        const sent = new BroadcastChannel('molis-work:model-ready');
        const seen = new BroadcastChannel('molis-work:model-ready');
        seen.onmessage = () => { sent.close(); seen.close(); resolve(true); };
        sent.postMessage('${key}');
      })`);
      await page.evaluate("race.prior.resolve(); race.checking");
      await check("two");

      const holdHtml = "race.taken = race.drop = false; race.html = Promise.withResolvers(); race.holdPage = true";
      const detail = async () => {
        await open("models?provider=timing");
        await page.wait("!race.oldField.isConnected && document.querySelector('[data-model-detail]')");
      };
      const deferredCalibration = async () => {
        await page.evaluate("race.deferred = Promise.withResolvers(); race.deferAt = 2; race.html.resolve()");
        await page.wait("race.deferred.snapshot && race.field()?.value");
      };
      // The deep link's replacement markup is read before the old write settles,
      // but its root is not mounted until after that write has been reconciled.
      await page.evaluate("race.pause(); race.oldField = race.field(); race.pick('one')");
      await page.wait("race.sending");
      count++;
      await detail();
      await page.evaluate(holdHtml);
      await open("models");
      await page.wait("race.taken");
      await page.evaluate("race.send.resolve(); race.release()");
      await page.wait("race.released && !race.oldField.disabled");
      await deferredCalibration();
      if (use === "default") {
        await page.wait("!document.querySelector('[data-model-fallback-choice]').disabled");
        assert.equal(await page.evaluate("document.querySelector('[data-model-fallback]').hidden"), true);
        await page.evaluate(`(() => {
          const selector = document.querySelector('[data-model-fallback-choice]');
          selector.value = JSON.stringify(['timing','one']);
          selector.dispatchEvent(new Event('change', {bubbles:true}));
        })()`);
        assert.equal(await page.evaluate("document.querySelector('[data-model-fallback-confirm]').open"), false);
      }
      await page.evaluate("race.deferred.resolve()");
      await page.wait("race.deferred.done && race.field()?.value && race.value() === 'one'");
      await check("one");

      if (use === "default") {
        await page.evaluate(`race.fallback = () => document.querySelector('[data-model-fallback-choice]');
          race.dialog = () => document.querySelector('[data-model-fallback-confirm]'); void 0`);
        await page.wait(`race.fallback() && !race.fallback().disabled && !race.fallback().closest('[data-model-fallback]').hidden
          && [...race.fallback().options].some(o => o.value === JSON.stringify(['timing','two']))`);
        assert.equal(await page.evaluate("!![...race.fallback().options].find(o => o.value === race.field().value)"), false);
        await page.evaluate(`race.fallback().value = JSON.stringify(['timing','two']);
          race.fallback().dispatchEvent(new Event('change',{bubbles:true}))`);
        await page.wait("race.dialog().open");
        assert.equal(await page.evaluate("race.dialog().querySelector('dd').textContent === race.field().selectedOptions[0].textContent"), true);
        await page.evaluate("race.dialog().close()");
        await page.wait("!race.fallback().disabled");
      }

      // A primary receipt invalidates an already open dialog before the
      // host can deliver the replacement options.
      if (use === "default") {
        await page.evaluate("race.pause(); race.pick('two')");
        await page.wait("race.sending");
        count++;
        await refresh(++version);
        await page.wait("!race.fallback().disabled && !race.fallback().closest('[data-model-fallback]').hidden");
        await page.evaluate(`race.fallback().value = JSON.stringify(['timing','two']);
          race.fallback().dispatchEvent(new Event('change',{bubbles:true}))`);
        await page.wait("race.dialog().open");
        await page.evaluate(holdHtml);
        await page.evaluate("race.send.resolve(); race.release()");
        await page.wait("race.taken && !race.dialog().open");
        await page.evaluate("race.dialog().close('confirm'); race.html.resolve()");
        await page.wait("race.value() === 'two' && !race.field().disabled && !race.fallback().disabled");
        await check("two");
        assert.equal(await page.evaluate("!!race.fallbackPost"), false);
        await choose("one");
      }
      // The replacement's initial preference read fails. Re-enter the cached
      // panel and recover the baseline without repeating the original write.
      await page.evaluate("race.pause(); race.oldField = race.field(); race.pick('two')");
      await page.wait("race.sending");
      count++;
      await detail();
      await page.evaluate(holdHtml);
      await open("models");
      await page.wait("race.taken");
      await page.evaluate("race.send.resolve(); race.release()");
      await page.wait("race.released && !race.oldField.disabled");
      await page.evaluate("race.failedRead = false; race.unreadable = true; race.html.resolve()");
      await page.wait("race.failedRead && race.field()?.value");
      await leave();
      await page.evaluate("race.unreadable = false");
      await back();
      await page.wait("race.value() === 'two' && race.finished >= race.pages");
      await check("two");

      // Cancel a newer preflight while the remounted panel is still
      // reconciling a committed change. The cached baseline must catch up.
      await page.evaluate("race.pause(); race.oldField = race.field(); race.pick('one')");
      await page.wait("race.sending");
      count++;
      await detail();
      await page.evaluate(holdHtml);
      await open("models");
      await page.wait("race.taken");
      await page.evaluate("race.send.resolve(); race.release()");
      await page.wait("race.released && !race.oldField.disabled");
      await deferredCalibration();
      await page.evaluate("race.stopRead('cancelled'); race.pick('three')");
      await page.wait("race.cancelled.snapshot");
      await leave();
      await page.evaluate("race.cancelled.resolve(); race.deferred.resolve()");
      await page.wait("race.cancelled.done && race.deferred.done && !race.cached.disabled");
      await back();
      await page.wait("race.value() === 'one' && race.finished >= race.pages");
      await check("one");
      await choose("two");

      for (const remount of [true, false]) {
        await page.evaluate("race.pause(); race.oldField = race.field(); race.pick('one')");
        await page.wait("race.sending");
        count++;
        if (remount) {
          await detail();
          await open("models");
          await page.wait("race.field()?.value && race.value() === 'two'");
        } else await refresh(++version);
        await choose("three");
        if (remount) {
          const other = use === "image" ? "default" : "image";
          await page.evaluate(`race.startNotices = race.notices.length;
            race.lastField = race.field();
            const other = document.querySelector('[data-model-${other}-choice]');
            other.value = JSON.stringify(['${use === "image" ? "timing" : "pictures"}','two']);
            other.dispatchEvent(new Event('change',{bubbles:true}))`);
          await page.wait("race.notices.length > race.startNotices && race.lastField !== race.field()");
          await check("three");
        }
        if (!remount) {
          await page.evaluate(holdHtml);
          await page.click(modelRoot + " [data-model-refresh]");
          await page.wait("race.taken");
        }
        await page.evaluate("race.offline = true; race.send.resolve()");
        await page.wait("race.committed");
        if (remount) await page.evaluate("race.unreadable = true; race.release()");
        if (!remount) {
          await page.evaluate("race.stopRead('lateCalibration'); race.release()");
          await page.wait("race.lateCalibration.snapshot && race.released && race.value() === 'one'");
          await page.evaluate("race.unreadable = true");
          await page.evaluate("race.html.resolve()");
          await wait("status", managed + "?fresh=1");
          finish("status", payload(++version).status);
          await page.evaluate("race.lateCalibration.resolve()");
          await page.wait("race.lateCalibration.done");
        }
        await page.wait("race.released && race.missed && race.value() === 'one' && !race.field().disabled");
        await check("one");
        await page.evaluate("race.unreadable = false; race.refuse = race.failRecovery = true; race.pick('two')");
        await page.wait(refusal);
        count++;
        await check("one");
        await page.evaluate("race.offline = race.unreadable = race.refuse = race.failRecovery = false");
        await choose("two");
      }

      for (const previous of ["removed", ""]) {
        const restoreOther = () => home.web.post("/api/settings/model-preferences", {
          key, layer: "personal", change: { set: previous ? value(previous) : {} }, request_id: crypto.randomUUID(),
        });
        await restoreOther();
        await page.evaluate("race.refuse = true; race.pick('three')");
        await page.wait(refusal);
        count++;
        await page.wait("race.finished >= race.pages && race.value() === 'one'");
        await check("one", previous);
        await page.evaluate("race.refuse = false");
        if (previous) await writeOther(previous);
        else await home.web.post("/api/settings/model-preferences", {
          key, layer: "personal", change: { set: {} }, request_id: crypto.randomUUID(),
        });
        await refresh(++version);
        await check("one", previous);
        await choose("two");
        await page.evaluate("race.pause(); race.oldField = race.field(); race.hold = 0; race.checking = race.undo(); void 0");
        await page.wait("race.sending");
        count++;
        await detail();
        await open("models");
        await page.wait("race.field()?.value && race.value() === 'two'");
        await page.evaluate("race.offline = true; race.send.resolve(); race.checking");
        await page.wait("race.missed");
        await check("one", previous);
        await page.evaluate("race.refuse = true; race.pick('three')");
        await page.wait(refusal);
        count++;
        await check("one", previous);
        await page.evaluate("race.offline = race.refuse = false");
      }

      // Undo completes after the shell acquired its markup but before mount.
      await choose("two");
      await page.evaluate("race.pause(); race.oldField = race.field(); race.hold = 0; race.checking = race.undo(); void 0");
      await page.wait("race.sending");
      count++;
      await detail();
      await page.evaluate(holdHtml);
      await open("models");
      await page.wait("race.taken");
      await page.evaluate("race.send.resolve(); race.checking");
      await deferredCalibration();
      await page.evaluate("race.refuse = true; race.pick('three')");
      await page.wait(refusal);
      count++;
      await page.evaluate("race.deferred.resolve(); race.refuse = false");
      await page.wait("race.deferred.done && race.value() === 'one' && race.finished >= race.pages");
      await check("one", "");

      // A different window changes the layer while the old receipt is held.
      // The two snapshots both display one but their revisions are different.
      await page.evaluate("race.pause(); race.block = 0; race.oldField = race.field(); race.pick('two')");
      await page.wait("race.committed");
      count++;
      await writeOther("one");
      await page.evaluate("race.unreadable = true; race.failedRead = false");
      await refresh(++version);
      await page.evaluate("race.offline = true; race.release()");
      await page.wait("race.released && !race.oldField.disabled");
      await check("one");
      assert.equal(await page.evaluate("race.notices.length === race.startNotices"), true);
      await page.evaluate("race.offline = race.unreadable = false");

      // On a refused write, restore the actual primary and its dependent row.
      await refresh(++version);
      await writeOther("two");
      await page.evaluate("race.refuse = true; race.pick('three')");
      await page.wait(refusal);
      count++;
      if (use === "default") {
        await page.wait("race.fallback() && !race.fallback().disabled && !race.fallback().closest('[data-model-fallback]').hidden");
        assert.equal(await page.evaluate("!![...race.fallback().options].find(o => o.value === race.field().value)"), false);
      }
      await check("two");
      await page.evaluate("race.refuse = false");

      await writeOther("one");
      await refresh(++version);
      for (const drop of [true, false]) {
        await choose("two");
        await page.evaluate("race.pause(); race.oldField = race.field(); race.hold = 0; race.checking = race.undo(); void 0");
        await page.wait("race.sending");
        count++;
        await page.evaluate(holdHtml);
        await page.click(modelRoot + " [data-model-refresh]");
        await page.wait("race.taken");
        await page.evaluate("race.send.resolve(); race.checking");
        await page.evaluate(`race.offline = true; race.drop = ${drop}; race.html.resolve()`);
        await wait("status", managed + "?fresh=1");
        finish("status", payload(++version).status);
        await page.wait("race.value() === 'one' && !race.field().disabled");
        await check("one");
        await page.evaluate("race.offline = race.drop = false");
      }

      // A successful save supersedes the refresh already holding the old list.
      await page.evaluate("race.pause(); race.hold = 0; race.pick('two')");
      await page.wait("race.sending");
      count++;
      await page.evaluate(holdHtml);
      await page.click(modelRoot + " [data-model-refresh]");
      await page.wait("race.taken");
      await page.evaluate("race.send.resolve()");
      await page.wait("race.notices.length > race.startNotices");
      await page.evaluate("race.offline = true; race.html.resolve()");
      await wait("status", managed + "?fresh=1");
      finish("status", payload(++version).status);
      await page.wait("race.missed && !race.field().disabled");
      await check("two");
      await page.evaluate("race.offline = false; race.dropCalibration = true");
      await choose("one");
      await page.evaluate("race.dropCalibration = race.unreadable = false; race.checking = race.undo(); void 0");
      await page.evaluate("race.checking");
      count++;
      await check("two");

      // A late response cannot roll back the user's successful refresh when
      // both recovery paths subsequently fail.
      for (const reject of [false, true]) {
        await choose("one");
        await page.evaluate("race.pause(); race.oldField = race.field(); race.pick('two')");
        await page.wait("race.sending");
        count++;
        if (!reject) {
          await page.evaluate("race.send.resolve()");
          await page.wait("race.committed");
        }
        await writeOther("three");
        await refresh(++version);
        await page.evaluate(`race.offline = race.unreadable = true; race.refuse = ${reject}; race.send.resolve(); race.release()`);
        await page.wait("!race.oldField.disabled");
        await check("three");
        await page.evaluate("race.offline = race.unreadable = race.refuse = false");
      }

      const snapshotVersion = () => page.evaluate<number>(`Number(race.field().closest('[data-model-uses]').dataset.${use}Revision)`);
      const storedVersion = async () => (await home.web.get<{ values: {key:string; revision:string}[] }>("/api/settings/model-preferences"))
        .values.find(item => item.key === key)!.revision;
      // Either receipt may arrive first while all subsequent reads are offline.
      for (const remount of [true, false]) for (const calibrating of [true, false]) {
        await choose("one");
        assert.equal(String(await snapshotVersion()), await storedVersion());
        await page.evaluate("race.pause(); race.oldField = race.field(); race.pick('two')");
        await page.wait("race.sending");
        count++;
        if (remount) {
          await detail();
          await open("models");
          await page.wait("race.field()?.value && race.value() === 'one'");
        } else await refresh(++version);
        await page.evaluate("race.stopReceipt(race.writes.length + 1); race.pick('three')");
        await page.wait("race.committed");
        count++;
        if (calibrating) {
          await page.evaluate("race.stopRead('early'); race.release()");
          await page.wait("race.early.snapshot?.model_id === 'three'");
        }
        await page.evaluate("race.unreadable = race.offline = true; race.send.resolve()");
        await page.wait("race.missed");
        await page.evaluate(calibrating ? "race.early.rejectRead = true; race.early.resolve()" : "race.release()");
        await page.wait("race.released && race.value() === 'two' && !race.field().disabled");
        await check("two");
        assert.equal(await page.evaluate("race.notices.length === race.startNotices"), true);
        await page.evaluate("race.offline = race.unreadable = false");
      }

      // A confirmed calibration remains authoritative if the next preflight fails.
      await page.evaluate("race.pause(); race.oldField = race.field(); race.pick('one')");
      await page.wait("race.sending");
      count++;
      await detail();
      await page.evaluate(holdHtml);
      await open("models");
      await page.wait("race.taken");
      await page.evaluate("race.send.resolve(); race.release()");
      await page.wait("race.released && !race.oldField.disabled");
      await deferredCalibration();
      await page.evaluate("race.stopRead('failing'); race.pick('three')");
      await page.wait("race.failing.snapshot");
      await page.evaluate("race.deferred.resolve()");
      await page.wait("race.deferred.done");
      await page.evaluate("race.offline = race.unreadable = race.failing.rejectRead = true; race.failing.resolve()");
      await page.wait(refusal);
      await check("one");
      await page.evaluate("race.offline = race.unreadable = false");

      // Replacing both rows after changing the other use must transfer the
      // newer revision even if the rendered choice appears unchanged.
      await choose("three");
      await page.evaluate("race.pause(); race.block = 0; race.oldField = race.field(); race.pick('two')");
      await page.wait("race.committed");
      count++;
      await writeOther("three");
      const priorRevision = await storedVersion();
      await page.evaluate(`(() => {
        const other = document.querySelector('[data-model-${use === "image" ? "default" : "image"}-choice]');
        other.value = JSON.stringify(['${use === "image" ? "timing" : "pictures"}','one']);
        other.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await page.wait("race.notices.length > race.startNotices && race.oldField !== race.field()");
      assert.equal(String(await snapshotVersion()), priorRevision);
      await page.evaluate("race.offline = race.unreadable = true; race.release()");
      await page.wait("race.released && !race.oldField.disabled");
      await check("three");
      assert.equal(await storedVersion(), priorRevision);
      await leave();
      await back();
      await check("three");
      if (use === "default") {
        assert.equal(await page.evaluate("!race.fallback().closest('[data-model-fallback]').hidden"), true);
        assert.equal(await page.evaluate("!![...race.fallback().options].find(o => o.value === race.field().value)"), false);
      }
      await page.evaluate("race.offline = race.unreadable = false");

      // The page alone proves that a same-value undo is obsolete, even
      // before any preference calibration can succeed.
      for (const remount of [true, false]) {
        await choose("one");
        await choose("two");
        await page.evaluate("race.pause(); race.oldField = race.field(); race.hold = 0; race.checking = race.undo(); void 0");
        await page.wait("race.sending");
        count++;
        await writeOther("three");
        await writeOther("two");
        const newer = await storedVersion();
        await page.evaluate("race.unreadable = true; race.failedRead = false");
        if (remount) {
          await detail();
          await open("models");
        } else await refresh(++version);
        await page.wait("race.field()?.value && race.failedRead && race.signal.aborted");
        assert.equal(String(await snapshotVersion()), newer);
        await page.evaluate("race.send.resolve(); race.checking");
        await check("two");
        assert.equal(await storedVersion(), newer);
        await page.evaluate("race.unreadable = false");
      }

      // The sibling write's preference GET confirms the new selection
      // while the first receipt and the replacement list are still held.
      await choose("one");
      await page.evaluate("race.pause(); race.pick('two')");
      await page.wait("race.sending");
      count++;
      await refresh(++version);
      if (use === "default") {
        await page.wait("!race.fallback().disabled && !race.fallback().closest('[data-model-fallback]').hidden");
        await page.evaluate(`race.fallback().value = JSON.stringify(['timing','two']);
          race.fallback().dispatchEvent(new Event('change',{bubbles:true}))`);
        await page.wait("race.dialog().open");
      }
      await page.evaluate("race.send.resolve()");
      await page.wait("race.committed");
      await page.evaluate(holdHtml);
      await page.evaluate(`(() => {
        const other = document.querySelector('[data-model-${use === "image" ? "default" : "image"}-choice]');
        other.value = JSON.stringify(['${use === "image" ? "timing" : "pictures"}','three']);
        other.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await page.wait("race.taken && race.value() === 'two'");
      await check("two");
      if (use === "default") {
        assert.equal(await page.evaluate("race.dialog().open || !!race.fallbackPost"), false);
        await page.evaluate("race.dialog().close('confirm')");
      }
      await page.evaluate("race.html.resolve()");
      await page.wait("race.notices.length > race.startNotices && race.finished >= race.pages");
      await page.evaluate("race.release()");
      await page.wait("race.released && race.pages > race.atRelease && race.finished >= race.pages");
      await check("two");
      assert.equal(await page.evaluate("!!race.fallbackPost"), false);

      if (use === "default") {
        for (const persisted of [true, false]) {
          await choose("one");
          await choose("two");
          await page.evaluate("race.pause(); race.checking = race.undo(); void 0");
          await page.wait("race.sending");
          count++;
          if (persisted) {
            await page.evaluate("race.send.resolve()");
            await page.wait("race.committed");
          }
          await leave();
          await open("models");
          await page.wait("race.panel.isConnected && race.field().disabled");
          assert.equal(await page.evaluate("race.fallback().closest('[data-model-fallback]').hidden"), true);
          await page.evaluate(`race.fallback().value = JSON.stringify(['timing','one']);
            race.fallback().dispatchEvent(new Event('change',{bubbles:true}))`);
          assert.equal(await page.evaluate("race.dialog().open || !!race.fallbackPost"), false);
          await page.evaluate("race.send.resolve(); race.release(); race.checking");
          await page.wait("!race.field().disabled && !race.fallback().disabled && !race.fallback().closest('[data-model-fallback]').hidden");
          await check("one");
          assert.equal(await page.evaluate("!![...race.fallback().options].find(o => o.value === race.field().value)"), false);
        }
      } else {
        const primary = (id: string) => home.web.post("/api/settings/model-preferences", {
          key: "model.default_selection", layer: "personal", change: { set: { provider_id: "timing", model_id: id } }, request_id: crypto.randomUUID(),
        });
        const ready = async (id: string) => {
          await page.wait(`(() => {
            const row = document.querySelector('[data-model-fallback]');
            const current = document.querySelector('[data-model-default-choice]');
            const list = row.querySelector('select');
            return !row.hidden && !list.disabled && current.value === JSON.stringify(['timing','${id}'])
              && ![...list.options].some(option => option.value === current.value);
          })()`);
          assert.equal(await page.evaluate("!!race.fallbackPost"), false);
          await check("two");
        };
        await primary("two");
        await page.evaluate("race.refuse = true; race.pick('three')");
        await page.wait(refusal);
        count++;
        await ready("two");
        await page.wait(refusal);
        await primary("one");
        await page.evaluate("race.refuse = false; race.stopRead('leavingImage'); race.pick('three')");
        await page.wait("race.leavingImage.snapshot");
        await leave();
        await page.evaluate("race.leavingImage.resolve()");
        await page.wait("race.leavingImage.done && !race.cached.disabled");
        await back();
        await ready("one");
        await page.evaluate("race.unreadable = true");
        await refresh(++version);
        await page.wait("!document.querySelector('[data-model-fallback-error]').hidden");
        await leave();
        await primary("three");
        await page.evaluate("race.unreadable = false");
        await back();
        await ready("three");
        // Pause a passive HTML recovery, then let it replace the primary
        // while a newer save (or undo) is between preflight and receipt.
        for (const phase of ["preflight", "receipt", "tracks"]) for (const trigger of ["refusal", "cancel", "retry", "undo"]) {
          const undo = trigger === "undo";
          const refused = undo || trigger === "refusal";
          const target = undo ? "one" : "three";
          await primary("one");
          await page.evaluate(`race.refuse = false; race.unreadable = ${trigger === "retry"}`);
          await refresh(++version);
          if (trigger === "retry") await page.wait("!document.querySelector('[data-model-fallback-error]').hidden");
          else await ready("one");
          await page.evaluate(`(() => {
            const pick = document.querySelector('[data-judgment-pick]');
            pick.value = 'typesafe';
            pick.dispatchEvent(new Event('change',{bubbles:true}));
            const key = race.draft = document.querySelector('[data-judgment-key] input');
            key.value = 'unsubmitted';
            key.dispatchEvent(new Event('input',{bubbles:true}));
            race.primary = () => document.querySelector('[data-model-default-choice]');
            race.backup = () => document.querySelector('[data-model-fallback-choice]');
            race.selectPrimary = id => {
              const control = race.primary();
              if (control.disabled) throw Error('primary locked');
              control.value = JSON.stringify(['timing',id]);
              control.dispatchEvent(new Event('change',{bubbles:true}));
            };
          })()`);
          if (undo) {
            await page.evaluate("race.offline = true; race.missed = false; race.selectPrimary('two')");
            await page.wait("race.missed && !race.primary().disabled");
            await page.evaluate("race.offline = false");
          } else {
            if (trigger === "retry") await leave();
            await primary("two");
          }
          await page.evaluate("race.pagesBefore = race.pages; race.noticesBefore = race.notices.length; " + holdHtml);
          if (refused) {
            await page.evaluate("race.refuse = true; race.pick('three')");
            count++;
            await page.wait(refusal);
          } else if (trigger === "cancel") {
            await page.evaluate("race.stopRead('cancelImage'); race.pick('three')");
            await page.wait("race.cancelImage.snapshot");
            await leave();
            await page.evaluate("race.cancelImage.resolve()");
            await page.wait("race.cancelImage.done && !race.cached.disabled");
            await back();
          } else {
            await page.evaluate("race.unreadable = false");
            await back();
          }
          await page.wait("race.taken");
          await page.evaluate(`(() => {
            const send = race.transport = window.molisWorkRequest;
            race.post = Promise.withResolvers();
            race.receipt = Promise.withResolvers();
            race.primaryPosts = 0;
            window.molisWorkRequest = Object.assign(async (path, init) => {
              if (init?.body?.key !== 'model.default_selection') return send(path,init);
              race.primaryPosts++;
              await race.post.promise;
              const response = await send(path,init);
              race.receipt.saved = true;
              await race.receipt.promise;
              return response;
            },send);
            if (${phase === "preflight"}) race.stopRead('primaryRead');
            if (${undo}) race.checking = race.undo();
            else race.selectPrimary('three');
          })()`);
          const assertLocked = async () => {
            await page.evaluate(`race.backup().value = JSON.stringify(['timing','${target}']);
              race.backup().dispatchEvent(new Event('change',{bubbles:true}))`);
            assert.deepEqual(await page.evaluate(`[race.primary().disabled, race.backup().closest('[data-model-fallback]').hidden,
              document.querySelector('[data-model-fallback-confirm]').open, !!race.fallbackPost]`), [true, true, false, false]);
          };
          await page.wait(phase === "preflight" ? "race.primaryRead.snapshot" : "race.primaryPosts === 1");
          await page.evaluate("race.stopRead('backupRead'); race.html.resolve()");
          await page.wait("race.backupRead.snapshot");
          if (phase !== "receipt") {
            await page.evaluate("race.backupRead.resolve()");
            await page.wait("race.backupRead.done && !race.backup().disabled");
            if (phase === "preflight") {
              await leave();
              await back();
              await assertLocked();
              assert.equal(await page.evaluate("race.primaryPosts"), 0);
              await page.evaluate("race.primaryRead.resolve()");
              await page.wait("race.primaryPosts === 1");
            } else {
              for (const enabled of [true, false]) {
                await page.evaluate("document.querySelector('[data-managed-enabled]').click()");
                await page.wait(`!race.panel.hasAttribute('aria-busy') && !!race.primary() === ${!enabled}`);
                assert.equal(await page.evaluate("document.querySelector('[data-managed-enabled]').checked"), enabled);
              }
              await page.wait("!race.backup().disabled");
              await assertLocked();
            }
          }
          await page.evaluate("race.post.resolve()");
          await page.wait("race.receipt.saved");
          await page.evaluate("race.backupRead.resolve()");
          await page.wait("race.backupRead.done && !race.backup().disabled");
          await leave();
          await back();
          await assertLocked();
          await page.evaluate("race.receipt.resolve()");
          await ready(target);
          await page.wait("!race.primary().disabled && race.finished === race.pages");
          assert.deepEqual(await page.evaluate(`[race.primaryPosts, race.pages - race.pagesBefore, race.notices.length - race.noticesBefore,
            race.draft.isConnected && race.draft.value, document.querySelector('[data-model-image-error]').hidden,
            [...race.backup().options].filter(o=>o.value).map(o=>JSON.parse(o.value)[1]).sort()]`),
            [1, phase === "tracks" ? 4 : 2, undo ? 0 : 1, "unsubmitted", !refused, ["one", "three", "two"].filter(id => id !== target)]);
          const { values } = await home.web.get<{ values: { key: string; value: unknown }[] }>("/api/settings/model-preferences");
          assert.deepEqual(values.find(item => item.key === "model.default_selection")!.value, { provider_id: "timing", model_id: target });
          assert.deepEqual(values.find(item => item.key === "model.fallback_selection")!.value, {});
          await page.evaluate("window.molisWorkRequest = race.transport; race.draft.value = ''; race.refuse = false");
        }

      }

      // Exercise the real shared toast, including restoration of a removed preference.
      await writeOther("removed");
      await refresh(++version);
      await check("one", "removed");
      await page.evaluate("window.molisToast = race.realToast; race.pick('two')");
      const undoButton = ".is-visible [data-toast-action]";
      await page.wait(`document.querySelector('${undoButton}') && !race.field().disabled`);
      count++;
      await check("two");
      await page.evaluate("race.offline = true; race.atUndo = race.pages");
      await page.click(undoButton);
      await page.wait("race.pages > race.atUndo && race.missed && !race.field().disabled");
      count++;
      await check("one", "removed");
      await page.evaluate("race.refuse = race.failRecovery = true; race.pick('three')");
      await page.wait(refusal);
      count++;
      await check("one", "removed");
    });
  }
  await t.test("retries overlapping cursor pages once, retaining unique ledger and order rows", async child => {
    const session = await loadingSession(child, chrome, "panel600");
    const { page, open, wait, finish } = session;
    const data = payload(1);
    await open("subscription");
    await wait(...first);
    for (const path of [overview, plans, balance] as const) finish(path, data[path]);
    const order = { product: "WORK", ownerKind: "USER", ownerId: "alice", planId: "pro", planVersion: 1,
      interval: "YEAR", status: "PAID", currency: "CNY", amountMinor: "8000", createdAt: Date.now() };
    for (const path of [ledger, "orders"]) {
      if (path === "orders") await page.click(subRoot + " [data-do=orders]");
      await wait(path);
      const more = path + "?cursor=more";
      const row = (id: string) => ({ ...(path === ledger ? data[ledger].items[0] : order), id });
      await page.evaluate(`(() => {
        const send = window.molisWorkRequest;
        let refuse = true;
        window.molisWorkRequest = Object.assign(async (key, init) => {
          if (key === '${billing + more}' && refuse) { refuse = false; throw Error('offline'); }
          return send(key,init);
        }, send);
      })()`);
      finish(path, { items: [row("a"), row("b")], nextCursor: "more" });
      await page.wait("document.querySelector('[data-do=page-retry]')");
      const ids = () => page.evaluate("Array.from(document.querySelectorAll('[data-rows] details'), row => row.dataset.id)");
      assert.deepEqual(await ids(), ["a","b"]);
      await page.click(subRoot + " [data-do=page-retry]");
      await wait(more);
      finish(more, { items: [row("b"), row("c")], nextCursor: null });
      await page.wait("document.querySelector('[data-rows] details[data-id=c]')");
      assert.deepEqual(await ids(), ["a","b","c"]);
      assert.equal(count(session, billing + path), 1);
      assert.equal(count(session, billing + more), 1);
    }
  });
});

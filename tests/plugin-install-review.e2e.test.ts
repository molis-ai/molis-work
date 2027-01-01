import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { codeBundle, PACKAGE_PLUGIN_ID, packageAuthor } from "./fixtures/code-package.js";
import { contentBundle, CONTENT_PLUGIN_ID } from "./fixtures/content-package.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("114-3a switch spaces, enable a required plugin and install only where confirmed", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user");
  if (!browser) return;
  const { projectId, web } = browser;
  assert.ok(projectId, "the user fixture must start in a project");
  const git = builtinPluginUuid("git");
  const members = async (id: string) => {
    const { projects } = await web.get<{ projects: { project_id: string; plugins: string[] }[] }>("/api/settings/project-plugins");
    return projects.find(row => row.project_id === id)!.plugins;
  };
  const bundle = codeBundle(undefined, (_files, manifest) => ({
    ...manifest, requires: [{ capability_id: "git.pulls.here", reason: "Read changes" },
      { capability_id: "missing.notes.list", reason: "Import additional notes", optional: true }],
    state_machines: [{ machine_id: PACKAGE_PLUGIN_ID + ".note", version: 1, initial: "draft", terminal: ["kept"], states: { draft: "idle", kept: "done" } }],
  }));
  const url = browser.origin + "/projects/" + projectId + "/settings/plugins";
  await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound === '1'");
  const pickFile = (file: typeof bundle) =>
    browser.evaluate(`(() => {
      const input = document.querySelector('[data-plugin-trust-pick]'), dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(JSON.stringify(file))}], "notes.json", { type: "application/json" }));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  const choose = async () => {
    await pickFile(bundle);
    await browser.waitFor("document.querySelector('[data-install-confirm]')?.disabled === true");
  };
  const change = (target: string) => browser.evaluate(`(() => {
    const picker = document.querySelector('[data-install-space]');
    picker.value = ${JSON.stringify(target)};
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await browser.setViewport(600, 850);
  // Only the second project has this skill's scene. A failed first preview must not trap the user.
  const other = (await createProject(web, "Field notes")).project_id;
  const path = "/projects/" + other + "/api/plugin-trust/install/";
  const source = codeBundle(undefined, undefined, { pluginId: "9f39a651-249d-4fcb-9915-0b25dec581b8", name: "Field Notes", memoryScene: "field-notes" });
  const { preview_id } = await web.post<{ preview_id: string }>(path + "preview", { bundle: source });
  await web.post(path + "confirm", { preview_id, consent: true });
  await pickFile(contentBundle(packageAuthor(), { skills: [{ id: "notes-check", applies_to: "field-notes" }] }));
  await browser.waitFor("!!document.querySelector('.plugin-trust-review [role=alert]') && !!document.querySelector('[data-install-space]')");
  assert.equal(await browser.evaluate("!!document.querySelector('[data-install-confirm]')"), false);
  await change(other);
  await browser.waitFor("document.querySelector('[data-install-confirm]')?.disabled === false");
  assert.equal(await browser.evaluate("document.querySelector('[data-install-space]').value"), other);
  await browser.click(".plugin-trust-review .plugin-trust-actions button:not([data-install-confirm])");
  assert.equal((await members(other)).includes(CONTENT_PLUGIN_ID), false);
  await choose();
  const facts = await browser.evaluate(`(() => {
    const panel = document.querySelector(".plugin-trust-review");
    return [panel.querySelector("select").value, panel.querySelector("[data-need=required] button").dataset.installEnable,
      panel.querySelector("[data-need=optional]").innerText.includes("Import additional notes"),
      [...panel.querySelectorAll(".install-states svg")].map(r => r.dataset.ringFamily)];
  })()`);
  assert.deepEqual(facts, [projectId, git, true, ["idle", "done"]]);
  await browser.click(".plugin-trust-review .plugin-trust-actions button:not([data-install-confirm])");
  assert.equal((await members(projectId)).includes(git), false);
  assert.equal((await members(projectId)).includes(PACKAGE_PLUGIN_ID), false);
  await choose();
  // Hold a real preview until a later selection wins, then fail one read. Neither may enable a stale confirmation.
  await browser.evaluate(`(() => {
    const previous = globalThis.molisWorkRequest, held = Promise.withResolvers();
    let read = 0;
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (!path.endsWith("/install/preview")) return previous(path, options);
      read++;
      if (read === 1) {
        const shown = await previous(path, options);
        globalThis.releaseReview = held.resolve;
        await held.promise;
        return shown;
      }
      if (read === 3) {
        globalThis.molisWorkRequest = previous;
        throw new Error("Interrupted");
      }
      return previous(path, options);
    }, previous);
  })()`);
  await change(PERSONAL_SPACE_PROJECT_ID);
  await browser.waitFor("!!globalThis.releaseReview");
  await change(projectId);
  await browser.waitFor("document.querySelector('[data-install-confirm]')?.disabled === true");
  await browser.evaluate("globalThis.releaseReview()");
  assert.equal(await browser.evaluate("document.querySelector('[data-install-space]').value"), projectId);
  await change(PERSONAL_SPACE_PROJECT_ID);
  await browser.waitFor("!!document.querySelector('.plugin-trust-review [role=alert]')");
  assert.equal(await browser.evaluate("!!document.querySelector('[data-install-confirm]')"), false);
  await browser.click(".plugin-trust-review .plugin-trust-actions button:last-child");
  await browser.waitFor("!!document.querySelector('[data-install-enable]')");
  assert.equal(await browser.evaluate("document.querySelector('[data-install-space]').value"), PERSONAL_SPACE_PROJECT_ID);
  await browser.click("[data-install-enable]");
  await browser.waitFor("document.querySelector('[data-install-confirm]')?.disabled === false");
  assert.equal((await members(PERSONAL_SPACE_PROJECT_ID)).includes(git), true);
  assert.equal((await members(PERSONAL_SPACE_PROJECT_ID)).includes(PACKAGE_PLUGIN_ID), false);
  await browser.setViewport(390, 844, true);
  assert.equal(await browser.evaluate(`(() => {
    const panel = document.querySelector(".plugin-trust-review"), button = panel.querySelector("[data-install-confirm]").getBoundingClientRect();
    return panel.scrollWidth <= panel.clientWidth && button.width > 0 && button.left >= 0 && button.right <= innerWidth;
  })()`), true);
  await browser.click("[data-install-confirm]");
  await browser.waitFor("document.querySelector('[data-plugin-trust-preview]').hidden");
  assert.equal((await members(PERSONAL_SPACE_PROJECT_ID)).includes(PACKAGE_PLUGIN_ID), true);
  assert.equal((await members(projectId)).includes(PACKAGE_PLUGIN_ID), false);
  await choose();
  assert.equal((await members(projectId)).includes(PACKAGE_PLUGIN_ID), false);
  await browser.click("[data-install-enable]");
  await browser.waitFor("document.querySelector('[data-install-confirm]')?.disabled === false");
  await browser.click("[data-install-confirm]");
  await browser.waitFor("document.querySelector('[data-plugin-trust-preview]').hidden");
  assert.equal((await members(projectId)).includes(PACKAGE_PLUGIN_ID), true);

  // Both spaces already have this version. Done just closes, even after switching spaces.
  await pickFile(bundle);
  const installed = "document.querySelector('.plugin-trust-review .plugin-trust-facts') && !document.querySelector('[data-install-confirm]')";
  await browser.waitFor(installed);
  await change(PERSONAL_SPACE_PROJECT_ID);
  await browser.waitFor(installed);
  assert.deepEqual(await browser.evaluate(`(() => {
    const { molisWorkRequest: request, molisToast: toast } = window, effects = [];
    window.molisWorkRequest = Object.assign((path, options) => { effects.push(path); return request(path, options); }, request);
    window.molisToast = message => effects.push(message);
    try { document.querySelector('.plugin-trust-review .plugin-trust-actions button').click(); }
    finally { Object.assign(window, { molisWorkRequest: request, molisToast: toast }); }
    return [document.querySelector('[data-plugin-trust-preview]').hidden, effects];
  })()`), [true, []]);
});

test("114-3a a plugin page can hand off a package, while the space picker and final choice stay in Settings", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["feed"] });
  if (!browser) return;
  const { projectId, web, origin, sessionId } = browser;
  assert.ok(projectId);
  const owner = builtinPluginUuid("feed"), bundle = codeBundle();
  await browser.setViewport(1440, 960);
  browser.observePageClient(owner, "window.pageHost = host;");
  const child = await pluginFrameBrowser(t, browser, owner);
  await browser.navigate(() => browser.command("Page.navigate", { url: origin + "/projects/" + projectId + "/?openPlugin=" + owner }, sessionId));
  await child.waitFor("!!window.pageHost", 30_000);
  await child.evaluate(`(() => {
    const place = document.body.appendChild(document.createElement("div"));
    place.style.cssText = "position:fixed;left:24px;top:24px;width:720px;z-index:2147483647";
    window.offer = pageHost.packageInstall(place, { bundle: ${JSON.stringify(bundle)} });
  })()`);
  const change = "[data-install-sheet][data-stage=review] [data-framed-control=change]";
  await browser.waitFor(`!!document.querySelector("${change}")`, 30_000);
  await browser.waitFor("!document.querySelector('[data-install-sheet]').hasAttribute('data-unready')");
  assert.equal(await child.evaluate("!!document.querySelector('[data-install-space]')"), false);
  await browser.evaluate(`document.querySelector("${change}").click()`);
  assert.equal(await browser.evaluate("location.pathname"), "/projects/" + projectId + "/");
  await browser.navigate(() => browser.click(change));
  await browser.waitFor("document.querySelector('[data-install-confirm]')?.disabled === false", 30_000);
  assert.equal(await browser.evaluate("document.querySelector('[data-install-space]').value"), projectId);
  await browser.click(".plugin-trust-review .plugin-trust-actions button:not([data-install-confirm])");
  const { projects } = await web.get<{ projects: { plugins: string[] }[] }>("/api/settings/project-plugins");
  assert.ok(projects.every(space => !space.plugins.includes(PACKAGE_PLUGIN_ID)));
});

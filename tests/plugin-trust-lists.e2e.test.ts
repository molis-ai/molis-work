import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";

test("BL-1026 plugin lists load and retry independently, keeping focus and ignoring stale answers", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user");
  if (!browser) return;
  const url = browser.origin + "/projects/" + browser.projectId + "/settings/plugins";
  await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound === '1'");
  // Bind the shipping page in the document so a redraw of the other list really does lose keyboard focus.
  // Only its requests are controlled. Replies arrive in the order chosen here, without timers.
  const observed = await browser.evaluate(`(async () => {
    const original = document.querySelector("[data-plugin-trust-settings]");
    const root = original.cloneNode(true);
    delete root.dataset.pluginTrustBound;
    const find = name => root.querySelector("[data-plugin-trust-" + name + "]");
    const project = find("list"), home = find("home");
    project.replaceChildren(); home.replaceChildren(); original.replaceWith(root);
    const row = { plugin_id: ${JSON.stringify(PACKAGE_PLUGIN_ID)}, install_id: "project-copy", name: "Project", state: "running",
      uninstall_target: {}, manifest_available: true, permissions: [], jobs: [], consents: [] };
    const personal = { ...row, install_id: "home-copy", name: "Home", pending_defaults: [
      { port: "files", source_plugin_id: "system.materials", source_port: "items" }
    ] };
    const shared = { ...row, has_views: false, plugin_id: "shared", install_id: "shared", name: "Shared" };
    const homeOnly = { ...shared, plugin_id: "extra", install_id: "extra", name: "Personal" };
    const services = () => {
      const group = home.querySelector(".plugin-trust-count").closest("details");
      group.open = true;
      const visible = [...group.querySelectorAll("summary .plugin-trust-service strong")].filter(name => name.checkVisibility());
      return [group.checkVisibility(), group.querySelector(".plugin-trust-count").textContent, visible.map(name => name.textContent)];
    };
    const projects = [], homes = [], preview = Promise.withResolvers();
    let confirms = 0, grants = 0, uninstalls = 0;
    const restores = [], requests = [];
    const defer = queue => { const call = Promise.withResolvers(); queue.push(call); return call.promise; };
    const previous = globalThis.molisWorkRequest;
    globalThis.molisWorkRequest = Object.assign((path, options) => {
      if (path.endsWith("/bundled/list")) return Promise.resolve({ plugins: [], refused: [] });
      if (path.endsWith("/overview")) return defer(projects);
      if (path === "/api/settings/plugin-permissions/list") return defer(homes);
      if (path.endsWith("/install/preview")) return preview.promise;
      if (path.endsWith("/install/confirm")) { confirms++; return Promise.resolve({}); }
      if (path.endsWith("/installed/restore")) { requests.push(options.body); return defer(restores); }
      if (path.endsWith("/installed/uninstall")) { uninstalls++; return Promise.resolve({}); }
      if (path.endsWith("/grant-default-source")) { grants++; return Promise.resolve({}); }
      return previous(path, options);
    }, previous);
    globalThis.molisWorkBindPluginTrustSettings(root);
    globalThis.molisWorkBindPluginTrustSettings(root);
    const counts = () => [projects.length, homes.length];
    const error = list => list.querySelector("[role=alert]")?.textContent;
    const both = (list = project) => list.textContent.includes(globalThis.t.text("workbench.settings-plugins.also-personal-space-project-s-content-here"));
    const state = { initial: counts() };
    projects[0].resolve({ plugins: [row, shared] }); await Promise.resolve();
    const details = project.querySelector("details"), action = details.querySelector(".plugin-trust-actions button");
    details.open = true; action.focus();
    state.pending = [details.querySelector("strong").textContent, !action.disabled, !find("unknown").hidden, both()];
    homes[0].reject(new Error("Home unavailable")); await Promise.resolve();
    state.homeFailure = [error(home), home.hasAttribute("aria-busy"), !find("unknown").hidden, find("error").hidden];
    home.querySelector("[data-plugin-trust-retry]").click(); action.focus();
    state.homeRetry = counts();
    homes[1].resolve({ plugins: [personal, shared] }); await Promise.resolve();
    state.duplicates = services();
    state.homeRecovered = [details.open, document.activeElement === action, find("unknown").hidden, both()];

    home.querySelector("[data-pending-default]").click(); await Promise.resolve();
    projects[1].reject(new Error("Project unavailable")); await Promise.resolve();
    homes[2].resolve({ plugins: [{ ...personal, pending_defaults: [] }, shared, homeOnly] }); await Promise.resolve();
    state.homeServices = services();
    const summary = home.querySelector("summary"); summary.click();
    state.projectFailure = [grants, error(project), project.hasAttribute("aria-busy"), summary.querySelector("strong").textContent, find("error").hidden];
    project.querySelector("[data-plugin-trust-retry]").click(); summary.focus();
    state.projectRetry = counts();
    projects[2].resolve({ plugins: [row, shared] }); await Promise.resolve();
    state.personalOnly = services();
    state.projectRecovered = [summary.parentElement.open, document.activeElement === summary, both()];
    // Simulate another embedded page receiving a package while neither list is known. Its preview
    // already establishes that this copy is installed. The refresh overtakes both original reads.
    const next = root.cloneNode(true);
    delete next.dataset.pluginTrustBound;
    root.replaceWith(next);
    const later = next.querySelector("[data-plugin-trust-list]"), other = next.querySelector("[data-plugin-trust-home]");
    later.replaceChildren(); other.replaceChildren();
    sessionStorage.setItem("molis-work:kit-package", "{}");
    globalThis.molisWorkBindPluginTrustSettings(next);
    preview.resolve({ already_installed: true, already_installed_here: true, preview: { plugin_id: row.plugin_id } });
    await Promise.resolve();
    homes[4].resolve({ plugins: [] }); projects[4].resolve({ plugins: [{ ...row, name: "Latest" }] });
    await Promise.resolve();
    projects[3].reject(new Error("Too late")); homes[3].resolve({ plugins: [personal] }); await Promise.resolve();
    state.latest = [confirms, later.querySelector("strong")?.textContent, Boolean(other.querySelector("details")),
      both(later), next.querySelector("[data-plugin-trust-error]").hidden];
    // In the personal partition one installation can appear in both lists. Its old Home answer arrives after removal.
    const own = next.cloneNode(true);
    delete own.dataset.pluginTrustBound;
    own.dataset.project = ${JSON.stringify(PERSONAL_SPACE_PROJECT_ID)};
    next.replaceWith(own);
    const upper = own.querySelector("[data-plugin-trust-list]"), lower = own.querySelector("[data-plugin-trust-home]");
    upper.replaceChildren(); lower.replaceChildren();
    globalThis.molisWorkBindPluginTrustSettings(own);
    const stale = homes.at(-1);
    projects.at(-1).resolve({ plugins: [row] }); await Promise.resolve();
    upper.querySelector("summary").click();
    const keep = globalThis.t.text("workbench.settings-plugins.uninstall-keep-data");
    [...upper.querySelectorAll(".plugin-trust-actions button")].find(b => b.textContent === keep).click();
    await Promise.resolve();
    projects.at(-1).resolve({ plugins: [] });
    if (homes.at(-1) !== stale) homes.at(-1).resolve({ plugins: [] });
    await Promise.resolve();
    stale.resolve({ plugins: [row] }); await Promise.resolve();
    state.removed = [uninstalls, Boolean(upper.querySelector("details")), Boolean(lower.querySelector("details")),
      lower.hasAttribute("aria-busy")];
    const demo = own.cloneNode(true);
    delete demo.dataset.pluginTrustBound;
    own.replaceWith(demo);
    globalThis.molisWorkBindPluginTrustSettings(demo);
    const section = demo.querySelector("[data-plugin-trust-restore]");
    const target = { install_id: row.plugin_id, installation_generation: "removed", manifest_digest: "a".repeat(64) };
    const candidate = { plugin_id: row.plugin_id, target, package_digest: "b".repeat(64), name: "Reader", runtime_scope: "project", data_kept: true };
    const second = { ...candidate, plugin_id: "second", name: "Second", target: { ...target, install_id: "second", installation_generation: "second" } };
    projects.at(-1).resolve({ plugins: [], restorable: [candidate, second, { ...candidate, name: "Broken", damaged: true }] });
    homes.at(-1).resolve({ plugins: [] });
    await Promise.resolve();
    const restoreAction = section.querySelector("[data-restore-plugin]");
    state.restoreOffers = [!section.hidden, section.querySelectorAll("li").length, section.querySelectorAll("[data-restore-plugin]").length,
      section.textContent.includes(globalThis.t.text("workbench.installed.error.reinstall-app"))];
    restoreAction.click(); restoreAction.click();
    state.restoreBusy = [requests.length, restoreAction.disabled, requests[0].target.installation_generation, requests[0].package_digest === candidate.package_digest];
    section.querySelectorAll("[data-restore-plugin]")[1].click();
    restores[1].resolve({ plugin_id: second.plugin_id }); await Promise.resolve();
    projects.at(-1).resolve({ plugins: [{ ...row, plugin_id: second.plugin_id }], restorable: [candidate] });
    homes.at(-1).resolve({ plugins: [] }); await Promise.resolve();
    state.concurrentRestore = [section.querySelector("[data-restore-plugin]") === restoreAction, restoreAction.disabled, requests.length];
    restores[0].reject(new Error("Cannot start")); await Promise.resolve();
    state.restoreFailed = [restoreAction.disabled, error(section), restoreAction.textContent === globalThis.t.text("common.control.retry")];
    restoreAction.click();
    restores[2].reject(Object.assign(new Error("No answer"), { recovery: "check_result" })); await Promise.resolve();
    const reads = projects.length;
    restoreAction.click();
    state.reconciled = [requests.length, projects.length - reads];
    projects.at(-1).resolve({ plugins: [row] }); homes.at(-1).resolve({ plugins: [] }); await Promise.resolve();
    state.restored = [section.hidden, demo.querySelector("[data-plugin-trust-list]").textContent.includes("Project")];
    globalThis.molisWorkRequest = previous;
    return state;
  })()`);
  assert.deepEqual(observed, {
    initial: [1, 1], pending: ["Project", true, true, false], homeFailure: ["Home unavailable", false, true, true],
    duplicates: [false, "0", []], homeServices: [true, "2", ["Personal", "Shared"]], personalOnly: [true, "1", ["Personal"]],
    homeRetry: [1, 2], homeRecovered: [true, true, true, true],
    projectFailure: [1, "Project unavailable", false, "Home", true], projectRetry: [3, 3],
    projectRecovered: [true, true, true], latest: [0, "Latest", false, false, true],
    removed: [1, false, false, false],
    restoreOffers: [true, 3, 2, true], restoreBusy: [1, true, "removed", true],
    concurrentRestore: [true, true, 2], restoreFailed: [false, "Cannot start", true], reconciled: [3, 1], restored: [true, true],
  });
});

test("114-4 taking data out goes on where the settings redraw its row, calls nobody back from elsewhere on the page, and is told for what it came to", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user");
  if (!browser) return;
  const url = browser.origin + "/projects/" + browser.projectId + "/settings/plugins";
  await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound === '1'");
  const observed = await browser.evaluate(`(async () => {
    let root = document.querySelector("[data-plugin-trust-settings]");
    const previous = globalThis.molisWorkRequest, lists = [], places = [], exports = [], state = {};
    const defer = (queue, more = {}) => { const call = { ...Promise.withResolvers(), ...more }; queue.push(call); return call.promise; };
    globalThis.molisWorkRequest = Object.assign((path, options) => {
      if (path.endsWith("/bundled/list")) return Promise.resolve({ plugins: [], refused: [] });
      if (path.endsWith("/overview")) return defer(lists);
      if (path === "/api/settings/plugin-permissions/list") return Promise.resolve({ plugins: [] });
      if (path.endsWith("/data/places")) return defer(places);
      return previous(path, options);
    }, previous, { stream: (path, options) => {
      const going = defer(exports, options);
      options.signal.addEventListener("abort", () => exports.at(-1).reject(options.signal.reason));
      return going;
    } });
    const settled = () => new Promise(resolve => setTimeout(resolve, 0));
    // The settings as they are drawn again, with the plugin whose data they kept in them.
    const redraw = async () => {
      const next = root.cloneNode(true);
      delete next.dataset.pluginTrustBound;
      for (const name of ["list", "home", "kept-list"]) next.querySelector("[data-plugin-trust-" + name + "]").replaceChildren();
      root.replaceWith(next); root = next;
      globalThis.molisWorkBindPluginTrustSettings(root);
      lists.at(-1).resolve({ plugins: [], kept: [{ plugin_id: "money", name: "Money" }] });
      await settled();
    };
    const box = () => root.querySelector("[data-data-out]"), word = (key, args) => globalThis.t.text("workbench.plugin-data." + key, args), press = key => [...box().querySelectorAll("button")].find(button => button.textContent === word(key));
    const place = (project_id, more) => ({ project_id, name: project_id, rows: 3, files: 0, bytes: 10, ...more });
    await redraw();
    press("export").click();
    places[0].resolve({ plugin_id: "money", places: [place("Trip"), place("Linked", { rows: 0, refused: true }), place("Old", { recycled: true })] });
    await settled();
    state.asked = [...box().querySelectorAll("input")].map(({ checked, disabled }) => [checked, disabled]);
    state.why = box().textContent.includes(word("place-refused"));
    box().querySelectorAll("input")[2].click();
    await redraw();
    state.stillPicked = [...box().querySelectorAll("input")].map(({ checked }) => checked);
    box().querySelectorAll("input")[2].click();
    press("start").click();
    state.spaces = exports[0].body.spaces;
    exports[0].onProgress({ type: "progress", stage: "rows", progress: 0.4 });
    const words = box().textContent;
    await redraw();
    state.goesOn = [box().textContent === words, Boolean(press("cancel")), exports.length];
    exports[0].onProgress({ type: "progress", stage: "shelf", progress: 1 });
    state.putAway = Boolean(press("cancel"));
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere); elsewhere.focus();
    exports[0].resolve({ filename: "Money.zip", size_bytes: 2048, places: 1, rows: 3, files: 0, unread: [{ place: "Trip", kind: "values", read: 0 }], left_out: 0, shelf_item_id: "item" });
    await settled();
    state.done = [Boolean(box().querySelector("a[href*=item]")), box().textContent.includes(word("unread-values", { place: "Trip" })), document.activeElement === elsewhere];
    elsewhere.remove();
    await redraw();
    press("again").click();
    places[1].resolve({ plugin_id: "money", places: [place("Trip")] });
    await settled();
    press("cancel").click();
    await settled();
    state.cancelled = [exports[1].signal.aborted, box().textContent.includes(word("cancelled")), document.activeElement === press("export")];
    press("export").click();
    places[2].resolve({ plugin_id: "money", places: [] });
    await settled();
    state.none = box().textContent.includes(word("none"));
    press("export").click();
    places[3].reject(new Error("No answer"));
    await settled();
    const retry = box().querySelectorAll("[data-molis-failure-step=retry]");
    state.failed = [retry.length, box().querySelectorAll("button").length];
    retry[0].click();
    state.readAgain = places.length;
    globalThis.molisWorkRequest = previous;
    return state;
  })()`);
  assert.deepEqual(observed, {
    asked: [[true, false], [false, true], [false, false]], why: true, stillPicked: [true, false, true], spaces: ["Trip"], goesOn: [true, true, 1], putAway: false,
    done: [true, true, true], cancelled: [true, true, true], none: true, failed: [1, 2], readAgain: 5,
  });
});

test("114-4 a clearing that a space held back is not called done: the settings say so, with why, and name the version they clear", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user");
  if (!browser) return;
  const url = browser.origin + "/projects/" + browser.projectId + "/settings/plugins";
  await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound === '1'");
  const observed = await browser.evaluate(`(async () => {
    const original = document.querySelector("[data-plugin-trust-settings]"), root = original.cloneNode(true), previous = globalThis.molisWorkRequest, asked = [], state = {};
    delete root.dataset.pluginTrustBound;
    for (const name of ["list", "home"]) root.querySelector("[data-plugin-trust-" + name + "]").replaceChildren();
    original.replaceWith(root);
    const target = { install_id: "money", installation_generation: "one", manifest_digest: "a".repeat(64) }, since = { replaced_at: "2026-12-28T09:00:00.000Z" };
    const row = { plugin_id: "money", install_id: "money", name: "Money", state: "running", uninstall_target: target, manifest_available: true, permissions: [], jobs: [], consents: [], pending_defaults: [], previous: since };
    const moved = { project_id: "p", name: "Trip", state: "moved", tables: [{ table: "entries", to: "entries_2", rows: 2, left: 0 }] };
    globalThis.molisWorkRequest = Object.assign((path, options) => {
      if (path.endsWith("/bundled/list")) return Promise.resolve({ plugins: [], refused: [] });
      if (path.endsWith("/overview")) return Promise.resolve({ plugins: [row] });
      if (path === "/api/settings/plugin-permissions/list") return Promise.resolve({ plugins: [] });
      if (path.endsWith("/installed/usages")) return Promise.resolve({ everywhere: { usages: [], issues: [] }, spaces: [], not_open: [] });
      if (path.endsWith("/installed/earlier")) return Promise.resolve({ previous: since, spaces: [moved], held: [], clears: true });
      if (path.endsWith("/installed/earlier/clear")) { asked.push(options.body); return Promise.resolve({ spaces: [{ ...moved, state: "unreadable", tables: [] }], held: [{ reason: "unreadable", project_id: "p" }], clears: false }); }
      return previous(path, options);
    }, previous);
    globalThis.molisWorkBindPluginTrustSettings(root);
    const until = async what => { for (let turn = 0; !what() && turn < 200; turn += 1) await new Promise(resolve => setTimeout(resolve, 10)); return what(); };
    const word = key => globalThis.t.text("workbench.plugin-update." + key), before = () => root.querySelector("[data-plugin-before]");
    await until(() => root.querySelector("details.plugin-trust-item"));
    root.querySelector("details.plugin-trust-item").open = true;
    const button = key => [...before().querySelectorAll("button")].find(one => one.textContent === word(key));
    await until(() => before() && button("clear-old"));
    button("clear-old").click();
    before().querySelector("[data-clear-before]").click();
    await until(() => before().querySelector("[role=alert]"));
    state.asked = asked.map(({ plugin_id, replaced_at }) => [plugin_id, replaced_at]);
    state.said = [before().querySelector("[role=alert]").textContent === word("clear-held"), before().textContent.includes(word("held-unreadable"))];
    state.left = [Boolean(button("restore")), Boolean(button("clear-old"))];
    globalThis.molisWorkRequest = previous;
    return state;
  })()`);
  assert.deepEqual(observed, { asked: [["money", "2026-12-28T09:00:00.000Z"]], said: [true, true], left: [false, false] });
});

test("114-4 in the settings a version that is in place and does not start is told as that, with the way back in the same place", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user");
  if (!browser) return;
  const url = browser.origin + "/projects/" + browser.projectId + "/settings/plugins";
  await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound === '1'");
  const observed = await browser.evaluate(`(async () => {
    const original = document.querySelector("[data-plugin-trust-settings]"), root = original.cloneNode(true), previous = globalThis.molisWorkRequest, asked = [], state = {};
    delete root.dataset.pluginTrustBound;
    for (const name of ["list", "home"]) root.querySelector("[data-plugin-trust-" + name + "]").replaceChildren();
    original.replaceWith(root);
    const target = { install_id: "money", installation_generation: "two", manifest_digest: "a".repeat(64) }, since = { replaced_at: "2026-12-28T09:00:00.000Z" }, project = root.dataset.project;
    const row = { plugin_id: "money", install_id: "money", name: "Money", state: "crashed", uninstall_target: target, manifest_available: true, permissions: [], jobs: [], consents: [], pending_defaults: [], previous: since };
    const shown = { preview_id: "p", name: "Money", runtime_scope: "project", already_installed: false, already_installed_here: false, replacing: true, publisher: { publisher_id: "" }, preview: { plugin_id: "money", permissions: [], artifact_reads: [], declarations: [], jobs: [] } };
    globalThis.molisWorkRequest = Object.assign((path, options) => {
      if (path.endsWith("/bundled/list")) return Promise.resolve({ plugins: [], refused: [] });
      if (path.endsWith("/overview")) return Promise.resolve({ plugins: [row] });
      if (path === "/api/settings/plugin-permissions/list") return Promise.resolve({ plugins: [] });
      if (path === "/api/settings/project-plugins") return Promise.resolve({ projects: [{ project_id: project, display_name: "Here", canManagePlugins: true }] });
      if (path.endsWith("/installed/usages")) return Promise.resolve({ everywhere: { usages: [], issues: [] }, spaces: [], not_open: [] });
      if (path.endsWith("/installed/earlier")) return Promise.resolve({ previous: since, spaces: [], held: [], clears: true });
      if (path.endsWith("/install/preview")) { asked.push(options.body); return Promise.resolve(options.body.previous ? { ...shown, preview_id: "b", goes_back: since } : shown); }
      if (path.endsWith("/install/confirm")) return Promise.reject(Object.assign(new Error("no"), { code: "actions.execution_failed", body: { details: { install_phase: "start" } } }));
      return previous(path, options);
    }, previous);
    sessionStorage.setItem("molis-work:kit-package", "{}");
    globalThis.molisWorkBindPluginTrustSettings(root);
    const until = async what => { for (let turn = 0; !what() && turn < 300; turn += 1) await new Promise(resolve => setTimeout(resolve, 10)); return what(); };
    const word = key => globalThis.t.text("workbench.plugin-update." + key), review = () => root.querySelector(".plugin-trust-review"), button = key => [...review().querySelectorAll("button")].find(one => one.textContent === word(key));
    await until(() => review()?.querySelector("[data-install-confirm]"));
    review().querySelector("[data-install-confirm]").click();
    await until(() => review().querySelector("[role=alert]") && button("restore"));
    state.said = [review().textContent.includes(word("stopped-title")), review().textContent.includes(word("stopped-note")), Boolean(review().querySelector("[data-install-confirm]"))];
    button("restore").click();
    await until(() => review().querySelector(".go-back"));
    state.back = [Boolean(review().querySelector("[data-go-back-now]")), asked.at(-1)];
    globalThis.molisWorkRequest = previous;
    return state;
  })()`);
  assert.deepEqual(observed, { said: [true, true, false], back: [true, { previous: { plugin_id: "money", target: { install_id: "money", installation_generation: "two", manifest_digest: "a".repeat(64) } } }] });
});

test("114-4 the question before a plugin is taken off with its data stands in its own row and in no dialog, takes the keyboard and gives it back, and fits a narrow window", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user");
  if (!browser) return;
  const url = browser.origin + "/projects/" + browser.projectId + "/settings/plugins";
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound === '1'");
  const observed = await browser.evaluate(`(async () => {
    const original = document.querySelector("[data-plugin-trust-settings]"), root = original.cloneNode(true), previous = globalThis.molisWorkRequest, state = {};
    delete root.dataset.pluginTrustBound;
    for (const name of ["list", "home"]) root.querySelector("[data-plugin-trust-" + name + "]").replaceChildren();
    original.replaceWith(root);
    const none = { usages: [], issues: [] }, place = (name, more) => ({ project_id: name, name, rows: 3, files: 1, bytes: 9, ...more });
    const row = { plugin_id: "money", install_id: "money", name: "Money", state: "running", uninstall_target: { install_id: "money", installation_generation: "one", manifest_digest: "a".repeat(64) }, manifest_available: true, permissions: [{ permission: "storage:private", reason: "" }], jobs: [], consents: [], pending_defaults: [] };
    globalThis.molisWorkRequest = Object.assign((path, options) => {
      if (path.endsWith("/bundled/list")) return Promise.resolve({ plugins: [], refused: [] });
      if (path.endsWith("/overview")) return Promise.resolve({ plugins: [row] });
      if (path === "/api/settings/plugin-permissions/list") return Promise.resolve({ plugins: [] });
      if (path.endsWith("/installed/usages")) return Promise.resolve({ everywhere: none, spaces: ["a", "b", "c"].map(id => ({ project_id: id, title: id, ...none })), not_open: [] });
      if (path.endsWith("/installed/earlier")) return Promise.resolve({ spaces: [], held: [], clears: false });
      if (path.endsWith("/data/places")) return Promise.resolve({ plugin_id: "money", places: [place("River night screening in the old shipyard"), place("Old", { recycled: true })], unopened: 1 });
      return previous(path, options);
    }, previous);
    globalThis.molisWorkBindPluginTrustSettings(root);
    const until = async what => { for (let turn = 0; !what() && turn < 200; turn += 1) await new Promise(resolve => setTimeout(resolve, 10)); return what(); };
    const word = (key, args) => globalThis.t.text("workbench.settings-plugins." + key, args), ask = () => root.querySelector("[data-delete-ask]"), button = text => [...root.querySelectorAll("button")].find(one => one.textContent === text);
    await until(() => root.querySelector("details.plugin-trust-item"));
    root.querySelector("details.plugin-trust-item").open = true;
    const drop = await until(() => button(word("uninstall-delete-data-places", { count: 3 })));
    state.both = Boolean(button(word("uninstall-keep-data-places", { count: 3 })));
    drop.click();
    await until(() => ask()?.querySelector("[data-replace-part]"));
    const wide = ask().getBoundingClientRect();
    state.asked = [Boolean(ask().closest("details.plugin-trust-item")), document.querySelectorAll("dialog[open]").length, ask().querySelectorAll("[data-replace-part]").length, ask().contains(document.activeElement)];
    state.fits = [document.documentElement.scrollWidth <= innerWidth, [...ask().querySelectorAll("button")].every(one => { const box = one.getBoundingClientRect(); return box.left >= wide.left - 1 && box.right <= wide.right + 1; })];
    [...ask().querySelectorAll("button")].find(one => one.textContent === globalThis.t.text("common.control.cancel")).click();
    state.left = [ask(), document.activeElement === drop];
    globalThis.molisWorkRequest = previous;
    return state;
  })()`);
  assert.deepEqual(observed, { both: true, asked: [true, 0, 3, true], fits: [true, true], left: [null, true] });
});

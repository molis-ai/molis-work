import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host";
import { declarationManifest } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import type { PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// PG-002, S-94, install means grant (user decision 2026-11-28): the one consent at install allows every permission the Manifest declares, so
// neither the project settings page nor the Host settings door has a per-permission switch. RAC-950 the project's old switch route answers
// not found, for the person, a plugin's page or anyone else, and changes nothing; RAC-958 the Home's own plugins are listed through the Host
// settings door. The browser exercises the controls rendered for each location.
const SET = "/api/plugin-trust/permissions/set";
const HOME_SET = "/api/settings/plugin-permissions/set";
interface Overview { plugins: PluginInstalledView[] }
const timeout = 90_000;

async function setup(t: TestContext) {
  // Attach a page to a live test activation. Rendering the settings door does not require a bundled worker.
  const f = await serveHomeRuntime(t), project = await f.project("插件权限", ["pages"]);
  const prefix = `/projects/${project.project_id}`;
  const post = (path: string, body: unknown, init: { authorized?: boolean; headers?: Record<string, string> } = {}) => f.request(prefix + path, { method: "POST", body, ...init });
  const overview = async () => (await (await f.request(prefix + "/api/plugin-trust/overview")).json()) as Overview;
  const subject = async () => {
    const plugin = (await overview()).plugins.find(item => item.manifest_available && item.permissions.length > 1);
    assert.ok(plugin, "a plugin that ships with Molis Work asks for permissions");
    return { plugin };
  };
  return { ...f, project, prefix, post, overview, subject };
}

test("RAC-950 S-94 the project has no permission switch route: the person, another origin and a plugin's own page all find nothing, and nothing changes", { timeout }, async t => {
  const f = await setup(t), { plugin } = await f.subject();
  const before = JSON.stringify((await f.overview()).plugins.find(item => item.install_id === plugin.install_id));
  const body = { install_id: plugin.install_id, permission: plugin.permissions.at(-1)!.permission, granted: false };
  const answered = await f.post(SET, body);
  assert.equal(answered.status >= 400, true, `the person finds no switch route: ${await answered.clone().text()}`);
  assert.equal((await f.post(SET, body, { authorized: false })).status >= 400, true, "no control token");
  assert.equal((await f.post(SET, body, { headers: { origin: "http://127.0.0.1:1" } })).status >= 400, true, "another origin");
  const manifest = parsePluginManifest(declarationManifest({}));
  t.after(pluginPagesFor(f.home).connect({ manifest, install_id: "fixture", instance: { install_id: "fixture", installation_generation: "test" },
    project_id: f.project.project_id, actor_id: "web-user", assertCurrent() {} }));
  const opened = await f.post("/api/host/plugin-pages", { plugin_id: manifest.plugin_uuid });
  assert.equal(opened.status, 200, await opened.clone().text());
  assert.equal((await f.post(SET, body, { headers: { "x-molis-plugin-page": (await opened.json()).page_id as string } })).status >= 400, true, "a plugin's own page");
  const now = (await f.overview()).plugins.find(item => item.install_id === plugin.install_id)!;
  assert.equal(JSON.stringify(now), before, "nothing changed");
  for (const item of now.permissions) assert.deepEqual(Object.keys(item).sort(), ["permission", "reason"], `${item.permission} carries no switch state`);
});

test("RAC-958 S-94 the Host settings door lists the Home's plugins with their permissions only, and has no switch", { timeout }, async t => {
  // Batch 109-3 took the Home package runtime away, so no fixture installs a Home plugin here: the door is read as it answers.
  const f = await serveHomeRuntime(t);
  const listed = await f.request("/api/settings/plugin-permissions/list", { method: "POST", body: {} });
  assert.equal(listed.status, 200, await listed.clone().text());
  for (const plugin of ((await listed.json()) as Overview).plugins) {
    for (const row of plugin.permissions) assert.deepEqual(Object.keys(row).filter(key => key === "granted" || key === "required" || key === "requested"), [], `${plugin.plugin_id} ${row.permission}: no switch state`);
  }
  const answered = await f.request(HOME_SET, { method: "POST", body: { install_id: "any", permission: "storage:private", granted: false } });
  assert.equal(answered.status >= 400, true, `the Host settings door has no switch: ${answered.status}`);
});

test("RAC-2604 S-94 the Host settings door has no switch-off, switch-on, uninstall or repair: a signed package is installed in a partition and only that partition's door reaches it (batch 109-3)", { timeout }, async t => {
  const f = await serveHomeRuntime(t);
  for (const step of ["disable", "enable", "uninstall", "repair"] as const) {
    const target = { install_id: "install", installation_generation: "generation", manifest_digest: "digest" };
    const answer = await f.request(`/api/settings/plugin-permissions/${step}`, { method: "POST", body: { plugin_id: "60a0143d-8a80-48eb-9920-d485c632d850", keep_data: true, target } });
    // No Host route answers it: the request falls through to the answer for a request with no project, and no action ran.
    const body = await answer.json() as { error?: string; code?: string };
    assert.equal(answer.status, 400, `${step}: the Host settings door does not have it: ${JSON.stringify(body)}`);
    assert.equal(body.code, undefined, `${step}: no action answered it`);
  }
  // The list stays: the Home's own plugins are still listed there.
  const listed = await f.request("/api/settings/plugin-permissions/list", { method: "POST", body: {} });
  assert.equal(listed.status, 200, await listed.clone().text());
});

test("RAC-2606 S-94 only the project row can dispatch a lifecycle request", { timeout }, async t => {
  const browser = await openGoalBrowser(t, "user", () => {});
  if (!browser) return;
  const prefix = "/projects/" + browser.projectId;
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + prefix + "/settings/plugins" }, browser.sessionId));
  const result = await browser.evaluate(`(async () => {
    const root = document.querySelector('[data-plugin-trust-settings]').cloneNode(true);
    delete root.dataset.pluginTrustBound;
    const project = root.querySelector('[data-plugin-trust-list]'), home = root.querySelector('[data-plugin-trust-home]');
    project.replaceChildren(); home.replaceChildren();
    const name = 'R&D <em>sample</em>';
    const row = { name, plugin_id: 'fixture', install_id: 'fixture', state: 'running', uninstall_target: {},
      manifest_available: true, permissions: [{ permission: 'storage:private', reason: name }], jobs: [], consents: [] };
    const loaded = new Promise(resolve => new MutationObserver((_, observer) => {
      if (home.querySelector('details')) { observer.disconnect(); resolve(); }
    }).observe(home, { childList: true }));
    let dispatched;
    const request = new Promise(resolve => { dispatched = resolve; });
    globalThis.molisWorkRequest = async (path, options) => {
      if (path.endsWith('/bundled/list')) return { plugins: [], refused: [] };
      if (path.endsWith('/overview') || path.endsWith('/list')) return { plugins: [row] };
      dispatched({ path, body: options.body }); return {};
    };
    globalThis.molisWorkBindPluginTrustSettings(root);
    await loaded;
    const projectButtons = project.querySelectorAll('.plugin-trust-actions button');
    const view = { homeControls: home.querySelectorAll('button,input,select').length,
      homeName: home.querySelector('strong').textContent, markup: home.querySelectorAll('em').length,
      permissionSwitches: project.querySelectorAll('.plugin-trust-group input,.plugin-trust-group button').length };
    projectButtons[0].click();
    return { ...view, request: await request };
  })()`);
  assert.deepEqual(result, { homeControls: 0, homeName: "R&D <em>sample</em>", markup: 0, permissionSwitches: 0,
    request: { path: prefix + "/api/plugin-trust/installed/disable", body: { plugin_id: "fixture" } } });
});

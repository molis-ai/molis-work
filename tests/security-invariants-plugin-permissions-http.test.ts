import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// PG-002, S-94, install means grant (user decision 2026-11-28): the one consent at install allows every permission the Manifest declares, so
// neither the project settings page nor the Host settings door has a per-permission switch. RAC-950 the project's old switch route answers
// not found, for the person, a plugin's page or anyone else, and changes nothing; RAC-958 the Home's own plugins are listed through the Host
// settings door, whose old switch answers not found too; RAC-951 RAC-959 the 插件 page lists each permission with its reason and draws no switch.

const SET = "/api/plugin-trust/permissions/set";
const HOME_SET = "/api/settings/plugin-permissions/set";
const HOME_ROWS = /^draw\(\$\("home"\), readText\("workbench\.settings-plugins\.no-plugins-personal-space"\), personal\.map\(\(plugin\) => installed\(plugin, revoked, homeApi\)\)\);$/m;
interface Overview { plugins: PluginInstalledView[] }
const timeout = 90_000;
const trustScript = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(found => found[1]!).find(body => body.includes("molisWorkBindPluginTrustSettings"));

async function setup(t: TestContext) {
  // Cognia runs in each project it is added to (batch 108); its page is the plugin page that tries the old permission door.
  const f = await serveHomeRuntime(t), project = await f.project("插件权限", ["pages", "cognia"]);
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
  const opened = await f.post("/api/host/plugin-pages", { plugin_id: "io.molis.work.cognia" });
  assert.equal(opened.status, 200, await opened.clone().text());
  assert.equal((await f.post(SET, body, { headers: { "x-molis-plugin-page": (await opened.json()).page_id as string } })).status >= 400, true, "a plugin's own page");
  const now = (await f.overview()).plugins.find(item => item.install_id === plugin.install_id)!;
  assert.equal(JSON.stringify(now), before, "nothing changed");
  for (const item of now.permissions) assert.deepEqual(Object.keys(item).sort(), ["meaning", "permission", "reason"], `${item.permission} carries no switch state`);
});

test("RAC-951 RAC-959 S-94 the 插件 page lists each permission a plugin asked for with its reason and draws no switch, for a project's rows and the Home's", { timeout }, async t => {
  const f = await setup(t);
  const html = await (await f.request(f.prefix + "/settings/plugins")).text();
  assert.match(html, /data-plugin-trust-home/);
  const script = trustScript(html);
  assert.ok(script, "the page carries the plugin settings program");
  assert.doesNotThrow(() => new Function(script), "the program parses");
  assert.match(script, /const permissions = \(items\) => group\(readText\("workbench\.settings-plugins\.what-asks"\), readText\("workbench\.settings-plugins\.asks-no-permissions"\), items\.map\(\(item\) => row\(item\.permission, item\.reason, item\.meaning\)\)\);/,
    "each permission is a row of its name, its reason and its meaning");
  assert.match(script, /body\.append\(permissions\(plugin\.permissions\), jobs\(plugin\.jobs\)\)/, "a row lists its permissions and its jobs");
  assert.doesNotMatch(script, /"role", "switch"/, "no switch is drawn");
  assert.doesNotMatch(script, /permissions\/set/, "the page sends no permission switch");
  assert.doesNotMatch(script, /homeApi\("set"/, "the Home rows send no permission switch");
  assert.match(script, /^const homeApi = \(name, payload = \{\}\) => molisWorkRequest\("\/api\/settings\/plugin-permissions\/" \+ name, \{ body: payload \}\);$/m, "the shared Home helper uses the absolute Host door");
  assert.match(script, /^const homeData = \(await homeApi\("list"\)\)\.plugins;$/m, "the Home rows come from that door's list");
  assert.match(script, /^current = data\.plugins; personal = homeData;/m, "the latest complete response supplies those Home rows");
  assert.match(script, HOME_ROWS, "the Home's rows are drawn with the Home door's act");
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
    const target = { install_id: "install", installation_generation: "generation", version: "1.0.0", manifest_digest: "digest" };
    const answer = await f.request(`/api/settings/plugin-permissions/${step}`, { method: "POST", body: { plugin_id: "com.example.any", keep_data: true, target } });
    // No Host route answers it: the request falls through to the answer for a request with no project, and no action ran.
    const body = await answer.json() as { error?: string; code?: string };
    assert.equal(answer.status, 400, `${step}: the Host settings door does not have it: ${JSON.stringify(body)}`);
    assert.equal(body.code, undefined, `${step}: no action answered it`);
  }
  // The list stays: the Home's own plugins are still listed there.
  const listed = await f.request("/api/settings/plugin-permissions/list", { method: "POST", body: {} });
  assert.equal(listed.status, 200, await listed.clone().text());
});

test("RAC-2606 the 插件 page gives a Home row no switch-off, switch-on or uninstall and sends a project row's to the project's route, and draws the recovery error and the revoked publisher with textContent, a revoked publisher's row with its one sentence", { timeout }, async t => {
  const f = await setup(t);
  const html = await (await f.request(f.prefix + "/settings/plugins")).text();
  const script = trustScript(html)!;
  assert.match(script, HOME_ROWS, "a Home row is given the revoked publishers and the shared Home door's act");
  assert.match(script, /^const homeApi = \(name, payload = \{\}\) => molisWorkRequest\("\/api\/settings\/plugin-permissions\/" \+ name, \{ body: payload \}\);$/m, "its act goes to the absolute Host settings door with its payload");
  assert.match(script, /act = \(name, payload\) => api\("\/installed\/" \+ name, payload\)/, "a project row's act defaults to the project's route");
  assert.match(script, /body\.append\(controls\(plugin, revoked, act\)\)/, "the row hands its act to the buttons");
  assert.match(script, /if \(plugin\.trust === "pinned" && revoked && act !== homeApi\) body\.append\(controls\(plugin, revoked, act\)\)/, "a Home row draws no lifecycle buttons (batch 109-3)");
  // Revocation comes from the Host's trusted publisher pins, independently of the installation's recovery code.
  assert.match(script, /^const revoked = new Set\(data\.publishers\.filter\(\(pin\) => pin\.revoked_at\)\.map\(\(pin\) => pin\.key_id\)\);$/m);
  const revoked = 'if (revoked && revoked.has(plugin.publisher_signature)) body.append(el("span", "settings-muted", readText("workbench.settings-plugins.trust-its-publisher-was-revoked-no-longer-runs")));';
  // B47-F3: a missing package points to recovery. BL-692: an integration whose id another plugin now holds (a built-in
  // added by an upgrade, say) says so, rather than asking for a retry that cannot help.
  const recovery = 'else if (plugin.recovery_error) body.append(el("span", "settings-form-error", readText("workbench.settings-plugins.could-not-start-error", { error: readText(plugin.recovery_error === "plugin.publisher_revoked" ? "workbench.settings-plugins.publisher-revoked" : plugin.recovery_error === "plugin.manifest_version_invalid" ? "workbench.settings-plugins.platform-version-mismatch" : plugin.recovery_error === "plugin.package_missing" ? "workbench.unavailable-plugin-stage.package-damaged" : plugin.recovery_error === "plugin.integration_declaration_conflict" ? "workbench.settings-plugins.integration-id-taken" : "workbench.settings-plugins.retry-start") })));';
  assert.ok(script.includes(`${revoked}\n${recovery}`), "the revoked sentence wins, and recovery uses the stable code or the retry message");
  // The page's script carries the shared workbench code too, which writes markup elsewhere; this program is the one that draws the rows: from its binder (found by the flag only it sets) to the end of its closure.
  const begin = script.lastIndexOf("const bind = (root) => {", script.indexOf("root.dataset.pluginTrustBound"));
  const program = script.slice(begin, script.indexOf("})();", script.indexOf("molisWorkBindPluginTrustSettings(document)", begin)));
  assert.ok(program.includes("const controls = ") && program.includes("const load = "), "the slice holds the rows, their buttons and the loader");
  assert.match(program, /^const el = \(tag, className, text\) => \{ const node = document\.createElement\(tag\); if \(className\) node\.className = className; if \(text !== undefined && text !== null\) node\.textContent = text; return node; \};$/m, "row messages are assigned as textContent");
  assert.doesNotMatch(program, /innerHTML/);
});

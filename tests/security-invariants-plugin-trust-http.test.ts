import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { HomeConsentLedger } from "@molis-ai/molis-work-app-local-host/testing";
import { PACKAGE_PLUGIN_ID, packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { projectInstallation } from "./fixtures/installed-package-host.js";
import { residentManagement } from "./fixtures/resident-management.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";

// ac-trust T7, the interface's door: a project's 插件 page reads what is installed and installs a signed package, and takes an agreement
// back, through `/projects/<id>/api/plugin-trust/*`. RAC-407 every step that changes something is behind the control token and the page's origin, and the routes read nothing the entry says about
// who the person is; RAC-408 a package is previewed, then installed once the person consents; RAC-409 an agreement is taken back
// and the overview says so; RAC-406 the page is in the project's settings.

const sandboxTimeout = { timeout: 240_000 };
interface Overview { plugins: ProjectPluginInstalledView[] }

async function setup(t: Parameters<typeof residentManagement>[0]) {
  const env = await residentManagement(t, { completeText: null });
  const prefix = `${env.origin}/projects/${env.project.project_id}`;
  const send = async <Body = Record<string, unknown>>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string | undefined> } = {}) => {
    const response = await fetch(prefix + path, { method: init.method ?? "POST", headers: env.headers(init.headers), ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
    return { status: response.status, body: await response.json() as Body };
  };
  const overview = async () => (await send<Overview>("/api/plugin-trust/overview", { method: "GET" })).body;
  return { ...env, prefix, send, overview };
}

test("RAC-407 the plugin routes need the control token, take only the steps they name, and drop a body that says who the person is", { timeout: 240_000 }, async t => {
  const env = await setup(t);
  const bundle = codeBundle(packageAuthor());
  const control = ["installed/disable", "installed/enable", "installed/uninstall", "installed/restore"];
  for (const step of ["install/preview", "install/confirm", ...control]) {
    assert.equal((await env.send(`/api/plugin-trust/${step}`, { body: { bundle }, headers: { "x-molis-work-control-token": undefined } })).status >= 400, true, `${step} without the control token`);
    assert.equal((await env.send(`/api/plugin-trust/${step}`, { body: { bundle }, headers: { origin: "http://127.0.0.1:1" } })).status >= 400, true, `${step} from another origin`);
  }
  assert.equal((await env.send("/api/plugin-trust/install/preview", { body: { bundle }, headers: { origin: "http://127.0.0.1:1" } })).status >= 400, true, "another origin");
  assert.equal((await env.send("/api/plugin-trust/install/preview", { method: "GET" })).status >= 400, true, "a read of a step");
  assert.equal((await env.send("/api/plugin-trust/nowhere", { body: {} })).status >= 400, true, "no such step");
  // The entry stamps who acted; a `user_action` in the body is dropped before the action reads it (batch 113 W1-b), so it changes nothing.
  const said = { user_action: { source: "web", conversation_ref: "forged-conversation-ref", message_ref: "forged-message-ref" } };
  const forged = await env.send<{ code?: string }>("/api/plugin-trust/install/preview", { body: { bundle, ...said } });
  assert.equal(forged.status, 200, "the entry stamps who acted; the body is not read for it");
  for (const step of control) {
    const plain = await env.send(`/api/plugin-trust/${step}`, { body: { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true } });
    const forgedStep = await env.send(`/api/plugin-trust/${step}`, { body: { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true, ...said } });
    assert.deepEqual([forgedStep.status, (forgedStep.body as { code?: string }).code], [plain.status, (plain.body as { code?: string }).code], `${step}: the body is not read for who acted`);
  }
  for (const forged of ["forged-conversation-ref", "forged-message-ref"]) assertWrittenNowhere(env.home, forged, "who acted, as a body said it");
  // An agreement is not taken back here: the one door for it is the Host's settings route (S-77), so this route has no such step.
  assert.equal((await env.send("/api/plugin-trust/consents/revoke", { body: { consent_id: "x" } })).status >= 400, true, "no revoke step on the plugin page's routes");
});

test("RAC-408 a package is previewed (nothing is written), then installed once the person consents, and the overview lists it with what it asked for", sandboxTimeout, async t => {
  const env = await setup(t);
  const publisher = packageAuthor(), bundle = codeBundle(publisher);
  const before = await env.overview();
  const preview = await env.send<{ preview_id: string; preview: { permissions: Array<{ permission: string; reason: string }> } }>("/api/plugin-trust/install/preview", { body: { bundle } });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const shown = preview.body;
  assert.deepEqual(shown.preview.permissions, [{ permission: "storage:private", reason: "Keep the notes" }]);
  assert.deepEqual((await env.overview()).plugins.length, before.plugins.length, "a preview installs nothing");
  assert.equal((await env.send("/api/plugin-trust/install/confirm", { body: { preview_id: shown.preview_id, consent: false } })).body.code, "plugin.consent_required");
  assert.deepEqual(await env.overview(), before, "a confirmation without consent installs nothing");
  // B-13: a confirmation the person can correct (no consent yet) leaves the preview for the next try; an install uses it up.
  const installed = await env.send("/api/plugin-trust/install/confirm", { body: { preview_id: shown.preview_id, consent: true } });
  assert.equal(installed.status, 200, JSON.stringify(installed.body));
  assert.equal((await env.send("/api/plugin-trust/install/confirm", { body: { preview_id: shown.preview_id, consent: true } })).body.code, "plugin.preview_unknown", "a preview is used up by its installation");
  const after = await env.overview();
  const plugin = after.plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID)!;
  assert.deepEqual([plugin.plugin_id, plugin.manifest_available, plugin.permissions.map(item => item.permission)], [PACKAGE_PLUGIN_ID, true, ["storage:private"]]);
  assert.equal(after.plugins.some(item => item.plugin_id !== PACKAGE_PLUGIN_ID), true, "the plugins that ship with Molis Work are listed too, as such");
});

test("BL910-03 S-103 the person's install preview lists an installed package's terminal as its own row, in the platform's words, and changes nothing", { timeout: 240_000 }, async t => {
  const env = await setup(t);
  const before = await env.overview();
  const bundle = codeBundle(packageAuthor(), (_files, manifest) => {
    manifest.permissions = [...manifest.permissions, { permission: "terminal:run", reason: "Open a terminal" }];
  });
  const shown = await env.send<{ preview_id: string; preview: { permissions: Array<{ permission: string; reason: string }> } }>("/api/plugin-trust/install/preview", { body: { bundle } });
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  const row = shown.body.preview.permissions.find(item => item.permission === "terminal:run");
  assert.equal(row?.reason, "Open a terminal");
  // The platform's words for it (终端…运行程序) are the workbench's, beside this row in the person's language (RAC-405, batch 113 X-3).
  assert.deepEqual(Object.keys(row ?? {}).sort(), ["permission", "reason"]);
  assert.deepEqual(await env.overview(), before, "a preview installs nothing");
  assert.equal(existsSync(join(env.home, "plugin-packages")), false, "no kept package");
});

test("BL623-08 S-84 the project's 插件 page switches a signed plugin off and on and takes it off, as the person, and a preinstalled one the same way: each step is read back in the overview", sandboxTimeout, async t => {
  const env = await setup(t);
  const bundle = codeBundle(packageAuthor());
  const preview = await env.send<{ preview_id: string }>("/api/plugin-trust/install/preview", { body: { bundle } });
  assert.equal((await env.send("/api/plugin-trust/install/confirm", { body: { preview_id: preview.body.preview_id, consent: true } })).status, 200);
  const row = async () => (await env.overview()).plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID);
  assert.equal((await row())?.state, "running");
  const step = (name: string, body: Record<string, unknown> = {}) => env.send<{ plugin_id?: string; state?: string; code?: string }>(`/api/plugin-trust/installed/${name}`, { body: { plugin_id: PACKAGE_PLUGIN_ID, ...body } });
  assert.deepEqual((await step("disable")).body, { plugin_id: PACKAGE_PLUGIN_ID, state: "disabled" });
  const disabled = await row(); assert.equal(disabled?.state, "disabled");
  assert.equal((await step("enable")).body.code, "actions.input_invalid", "a project enable cannot skip the release seen by settings");
  assert.deepEqual((await step("enable", { expected_installation: projectInstallation(disabled!) })).body, { plugin_id: PACKAGE_PLUGIN_ID, state: "running" });
  assert.equal((await row())?.state, "running");
  assert.equal((await step("uninstall")).body.code, "actions.input_invalid", "taking it off says whether its data is kept");
  const target = (await env.overview()).plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID)!.uninstall_target;
  assert.ok(target, "the row names the installation an uninstall takes off (BL-915)");
  assert.equal((await step("uninstall", { keep_data: true })).body.code, "actions.input_invalid", "taking it off names the row's installation");
  assert.deepEqual((await step("uninstall", { keep_data: true, target })).body, { plugin_id: PACKAGE_PLUGIN_ID, state: "uninstalled" });
  assert.equal(await row(), undefined, "it is gone from the overview");
  assert.equal((await step("disable")).body.code, "plugin.state_invalid", "a plugin that is not installed here is not touched");
  // 129-6 ⑤a (user 2026-12-18, R3 and F1): a preinstalled plugin is switched off, on and taken off through the same door, read back the same way,
  // and each step holds at once for its actions (C-09): off, a call is refused and writes nothing; on, it answers; taken off, it is refused.
  const goals = async () => (await env.overview()).plugins.find(item => item.plugin_id === GOALS_PLUGIN_ID);
  const shipped = (name: string, body: Record<string, unknown> = {}) => step(name, { plugin_id: GOALS_PLUGIN_ID, ...body });
  const person = await env.host.localPersonContext(env.reference);
  const call = (capability_id: string, input: unknown) => env.host.actionClient(env.reference).invoke(person, { capability_id, provider_id: GOALS_PLUGIN_ID }, input);
  const write = (key: string) => call("goals.board.initialize", { idempotency_key: key });
  assert.ok(await call("goals.resume.summary", {}), "it answers while it runs");
  assert.deepEqual((await shipped("disable")).body, { plugin_id: GOALS_PLUGIN_ID, state: "disabled" });
  const off = await goals(); assert.equal(off?.state, "disabled");
  let facts = (await env.facts()).length;
  await assert.rejects(write("after-disable"), { code: "actions.plugin_disabled" }, "switched off, its write is refused at once");
  assert.equal((await env.facts()).length, facts, "and writes nothing");
  assert.equal((await shipped("enable")).body.code, "actions.input_invalid", "a project enable cannot skip the release seen by settings");
  assert.deepEqual((await shipped("enable", { expected_installation: projectInstallation(off!) })).body, { plugin_id: GOALS_PLUGIN_ID, state: "running" });
  assert.ok(await call("goals.resume.summary", {}), "switched on again, it answers");
  const listed = (await goals())?.uninstall_target;
  assert.ok(listed, "its row names the installation an uninstall takes off, as any plugin's does");
  assert.equal((await shipped("uninstall", { keep_data: true })).body.code, "actions.input_invalid", "taking it off names the row's installation");
  assert.deepEqual((await shipped("uninstall", { keep_data: true, target: listed })).body, { plugin_id: GOALS_PLUGIN_ID, state: "uninstalled" });
  assert.equal(await goals(), undefined, "it is gone from the overview");
  facts = (await env.facts()).length;
  await assert.rejects(write("after-uninstall"), { code: "actions.missing" }, "taken off, its write is refused");
  assert.equal((await env.facts()).length, facts, "and writes nothing");
});

test("RAC-409 taking an agreement back through the settings door writes revoked_at, and the overview shows it as revoked", sandboxTimeout, async t => {
  const env = await setup(t);
  const publisher = packageAuthor();
  const preview = await env.send("/api/plugin-trust/install/preview", { body: { bundle: codeBundle(publisher) } });
  await env.send("/api/plugin-trust/install/confirm", { body: { preview_id: (preview.body as { preview_id: string }).preview_id, consent: true } });
  const ledger = new HomeConsentLedger(env.home);
  const [given] = ledger.record({ plugin_id: PACKAGE_PLUGIN_ID, manifest_digest: "digest", granted_by: "user", grants: [{ kind: "default_group", subject: "group" }], at: "2026-10-25T00:00:00.000Z" });
  const listed = (await env.overview()).plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID)!;
  assert.deepEqual(listed.consents.map(item => [item.consent_id, item.revoked_at]), [[given!.consent_id, null]]);
  // The page takes an agreement back through the Host's settings door, the only one `plugins.consents.revoke@1` accepts (S-77).
  const revoked = await fetch(`${env.origin}/api/settings/plugin-consents/revoke`, { method: "POST", headers: env.headers(), body: JSON.stringify({ consent_id: given!.consent_id }) });
  assert.equal(revoked.status, 200, await revoked.clone().text());
  const after = (await env.overview()).plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID)!;
  assert.equal(after.consents.length, 1);
  assert.notEqual(after.consents[0]!.revoked_at, null, "kept as a row, marked revoked");
});

test("RAC-406 the project's settings has a 插件 page, in the directory and as an embedded section", { timeout: 240_000 }, async t => {
  const env = await setup(t);
  const page = await fetch(`${env.prefix}/settings/plugins`).then(response => response.text());
  assert.match(page, /data-plugin-trust-settings/);
  assert.match(page, new RegExp(`href="[^"]*/projects/${env.project.project_id}/settings/plugins"`), "the project settings navigation links it");
  const embedded = await fetch(`${env.prefix}/settings/plugins?embed=1`).then(response => response.text());
  assert.match(embedded, /data-plugin-trust-settings/);
  assert.doesNotMatch(embedded, /<main class="settings-shell">/, "an embedded section brings no page chrome");
});

test("SKC-10 S-skill-import disconnecting plugin confirmation cancels the real action before installation", { timeout: 240_000 }, async t => {
  const env = await setup(t), publisher = packageAuthor(), bundle = codeBundle(publisher);
  const preview = await env.send<{ preview_id: string }>("/api/plugin-trust/install/preview", { body: { bundle } });
  let entered!: () => void, resume!: () => void, observed!: () => void, settled!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
  const disconnected = new Promise<void>(resolve => { observed = resolve; }), completed = new Promise<void>(resolve => { settled = resolve; });
  const actionClient = env.host.actionClient.bind(env.host);
  env.host.actionClient = reference => {
    const client = actionClient(reference);
    return { ...client, async invoke(caller, action, input) {
      if (action.capability_id !== "plugins.install.confirm") return client.invoke(caller, action, input);
      assert.ok(caller.signal, "the HTTP door carries disconnection to the original caller");
      caller.signal.addEventListener("abort", observed, { once: true }); entered();
      try { await held; return await client.invoke(caller, action, input); } finally { settled(); }
    } };
  };
  const controller = new AbortController();
  try {
    const sending = fetch(env.prefix + "/api/plugin-trust/install/confirm", { method: "POST", headers: env.headers(), signal: controller.signal,
      body: JSON.stringify({ preview_id: preview.body.preview_id, consent: true }) });
    const rejected = assert.rejects(sending, { name: "AbortError" });
    await reached; controller.abort(); await disconnected; resume(); await rejected; await completed;
    assert.deepEqual(new HomeConsentLedger(env.home).consents(PACKAGE_PLUGIN_ID), [], "no consent after disconnection");
    assert.equal((await env.overview()).plugins.some(row => row.plugin_id === PACKAGE_PLUGIN_ID), false);
  } finally { resume(); env.host.actionClient = actionClient; }
});

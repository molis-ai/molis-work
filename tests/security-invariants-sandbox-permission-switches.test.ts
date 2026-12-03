// BL-701, install means grant (user decision 2026-11-28): what a signed sandboxed package's Manifest has no row for (sites, secrets, platform
// capabilities, background starts, an integration's source account) the Host projects from the verified release as rows of their own. They
// are listed with the rest, counted in the grant ceiling and, like every declared permission, held from the install the person consented to:
// there is no switch for them afterwards, and the operation that uses one runs through any door. Batch 109-3: a signed package is installed
// once into the Home's one install table and runs in the projects it is added to, so every case installs it into a project.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { actionReachesAudience, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { DatabaseSync } from "node:sqlite";
import { SANDBOX_PACKAGE_FILES, type PluginDefinition, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { platformPermissionMeaning, type PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { SandboxPluginContract } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import { pluginComponentChoices, type PluginComponentNode, type PluginComponentPlan } from "@molis-ai/molis-work-design-system";
import { sandboxProjectedPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { MemoryPluginRuntimeRepository, PluginRuntime, readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import { pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { newPublisher, signedPackage } from "./fixtures/sandbox-package.js";
import { fixture, mac, operate, operationsOf, person, ref } from "./fixtures/home-sandbox.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { ISOLATED_HOST_IDS } from "./fixtures/isolated-host.js";

const ID = "184cec63-8176-4882-ad27-3508b1ac7a38";

/** The notes package, plus `probe`, which counts its own runs and then calls `capability`, answering what became of the call, and `runs`. */
const switchesPackage = (capability: string) => signedPackage(newPublisher(), files => {
  const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
  contract.operations.find(operation => operation.id === "notes.add")!.effects.storage = ["read", "write"];
  const none = { type: "object", properties: {}, required: [] } as const;
  contract.operations.push({ id: "probe", kind: "command", effect: "local_write", input: none, output: { type: "string" }, errors: [], effects: { storage: ["read", "write"], capabilities: [capability] }, examples: [{ input: {}, output: "x" }] },
    { id: "runs", kind: "query", input: none, output: { type: "number" }, errors: [], effects: { storage: ["read"] }, examples: [{ input: {}, output: 0 }] });
  contract.pages[0]!.regions[0]!.operationIds.push("probe", "runs");
  files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
  const presentation = JSON.parse(files[SANDBOX_PACKAGE_FILES.interface]!) as { parts: PluginComponentPlan[]; nodes: PluginComponentNode[] };
  const probe: PluginComponentPlan = { id: "probe", pageId: "home", regionId: "main", intent: "action", purpose: "Run the permission probe",
    props: { submitLabel: "Run probe" }, submit: { operationId: "probe", input: {} } };
  presentation.parts.push(probe);
  presentation.nodes.push({ ...probe, kind: pluginComponentChoices(probe, contract)[0]!.kind });
  files[SANDBOX_PACKAGE_FILES.interface] = JSON.stringify(presentation);
  files[SANDBOX_PACKAGE_FILES.entrypoint] += `operations.runs = async (_input, sdk) => Number((await sdk.storage.get('runs')) ?? '0');
operations.probe = async (_input, sdk) => { await sdk.storage.set('runs', String(Number((await sdk.storage.get('runs')) ?? '0') + 1)); try { await sdk.capability.call(${JSON.stringify(capability)}, {}); return 'allowed'; } catch (error) { return error.code ?? String(error); } };\n`;
}, { pluginId: ID });

/** A read in the project that a plugin may call and that needs no input. */
const plainRead = async (client: { discover(caller: ActionCallContext): readonly ActionView[] | Promise<readonly ActionView[]> }, caller: ActionCallContext) => {
  const read = (await client.discover(caller)).find(view => view.action.kind === "query" && view.action.scope === "project" && actionReachesAudience(view.action, "plugin")
    && view.availability.available !== false && !view.action.permissions.length && !(view.action.input_schema as { required?: string[] }).required?.length);
  assert.ok(read, "the Host offers a read in the project");
  return read;
};

/** The package's record in the Home's one install table (batch 109-3). */
const installRecordIn = (store: <Result>(read: (db: DatabaseSync) => Result) => Result) => store(db => readPluginRuntimeRecords(db).find(item => item.plugin_id === ID)!);

async function rig(t: TestContext) {
  // Served, so the project is the one the Home's catalog lists (UPP-21).
  const h = await fixture(t, { listed: true });
  const caller = h.projectCaller();
  const read = await plainRead(h.projectClient(), caller);
  let served = await serveTestHost(null, { home: h.home, host: h.host });
  t.after(() => served.close());
  const record = () => installRecordIn(h.store);
  const list = async () => (await h.projectClient().invoke(person(), ref(pluginInstallActions.installed), {}) as { plugins: PluginInstalledView[] }).plugins.find(plugin => plugin.plugin_id === ID)!.permissions;
  const run = async (operation: string, input: unknown = {}) => operate(h.projectClient(), caller, await operationsOf(h.projectClient(), caller, ID), operation, input);
  await h.install(switchesPackage(read.capability_id));
  return { list, run, record, runs: () => run("runs") as Promise<number>, get served() { return served; },
    async reopen() { await served.close(); await h.reopen(); served = await serveTestHost(null, { home: h.home, host: h.host }); } };
}

test("B27-PERM-01 BL-701 a projected row is listed with its platform meaning, held from the install, and its operation runs; a restart keeps it", mac, async t => {
  const r = await rig(t);
  const before = r.record();
  assert.deepEqual(before.grants, ["capabilities:call", "storage:private"], "installing granted the projected row with the Manifest's");
  const rows = await r.list(), row = rows.find(item => item.permission === "capabilities:call");
  assert.ok(row, "the projected row is listed");
  assert.equal(row.meaning, platformPermissionMeaning("capabilities:call"));
  assert.ok(!rows.some(item => item.permission === "network:request"), "only what this release asks for is projected");
  assert.equal(await r.run("probe"), "allowed"); assert.equal(await r.runs(), 1);
  assert.equal(await r.run("notes.add", { text: "kept" }), true);
  await r.reopen();
  assert.equal(r.record().grants.includes("capabilities:call"), true, "a restart keeps it");
  assert.equal(await r.run("probe"), "allowed"); assert.equal(await r.runs(), 2);
  assert.deepEqual(await r.run("notes.list", {}), [{ id: "1", text: "kept" }], "the plugin's data is kept");
  const after = r.record();
  assert.deepEqual([after.install_id, after.manifest_digest, after.publisher_signature, after.version], [before.install_id, before.manifest_digest, before.publisher_signature, before.version]);
  // The Host's settings have no switch for it (the project's door is checked below, on a project the served Home lists).
  const answered = await fetch(r.served.origin + "/api/settings/plugin-permissions/set", { method: "POST", headers: { origin: r.served.origin, "content-type": "application/json",
    "x-molis-work-control-token": r.served.controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ install_id: after.install_id, permission: "capabilities:call", granted: false }) });
  assert.equal(answered.status >= 400, true, "there is no switch to turn it off");
  assert.equal(await r.run("probe"), "allowed", "and it still runs");
});

// QEA-138: the original page uses the protected component action gateway.
test("B27-PERM-02 BL-701 the plugin's own page runs the operation that uses a projected row through the component gateway; the retired call route stays refused", mac, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Projected rows"), prefix = `/projects/${project.project_id}`;
  const client = f.host.actionClient(project.reference), caller = person(project.project_id);
  const read = await plainRead(client, caller);
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle: switchesPackage(read.capability_id) }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true, pin_label: "Test publisher" });
  const runs = async () => operate(client, caller, await operationsOf(client, caller, ID), "runs", {}) as Promise<number>;
  const postFromPage = async (path: string, body: unknown) => {
    const page = await f.request(prefix + `/plugins/${ID}?frame=workbench`);
    assert.equal(page.status, 200);
    const pageId = /"page_id":"([^"]+)"/u.exec(await page.text())?.[1];
    assert.ok(pageId);
    return f.request(prefix + path, { method: "POST", headers: { "x-molis-plugin-page": pageId }, body });
  };
  const retired = await postFromPage(`/api/plugins/${ID}/call`, { operation: "probe", input: {} });
  assert.equal(retired.status, 403);
  assert.equal((await retired.json()).code, "actions.forbidden");
  assert.equal(await runs(), 0);
  const accepted = await postFromPage("/api/host/plugin-page-actions", { mode: "component_submit", component_id: "probe", payload: {} });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.equal(await accepted.json(), "allowed");
  assert.equal(await runs(), 1);
  // The project's settings door has no switch either, with the page's header or without it, and the operation still runs.
  const installId = (await client.invoke(caller, ref(pluginInstallActions.installed), {}) as { plugins: PluginInstalledView[] }).plugins.find(row => row.plugin_id === ID)!.install_id;
  const asked = { install_id: installId, permission: "capabilities:call", granted: false };
  const plain = await f.request(prefix + "/api/plugin-trust/permissions/set", { method: "POST", body: asked });
  assert.equal(plain.status, 404, await plain.clone().text());
  const fromPage = await postFromPage("/api/plugin-trust/permissions/set", asked);
  assert.ok(fromPage.status === 404 || fromPage.status === 403, await fromPage.clone().text());
  assert.equal(await (await postFromPage("/api/host/plugin-page-actions", { mode: "component_submit", component_id: "probe", payload: {} })).json(), "allowed");
  assert.equal(await runs(), 2);
});

/** A package with `fetch` (one site) and `signed` (the same site with a saved secret); each counts its runs before doing anything else. */
const sitesPackage = () => signedPackage(newPublisher(), files => {
  const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
  const none = { type: "object", properties: {}, required: [] } as const;
  for (const [id, effects] of [["fetch", { storage: ["read", "write"], networkDomains: ["api.example.test"] }], ["signed", { storage: ["read", "write"], networkDomains: ["api.example.test"], secretRefs: ["token"] }]] as const) {
    contract.operations.push({ id, kind: "command", effect: "local_write", input: none, output: { type: "number" }, errors: [], effects: structuredClone(effects) as never, examples: [{ input: {}, output: 1 }] });
  }
  contract.pages[0]!.regions[0]!.operationIds.push("fetch", "signed");
  files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
  files[SANDBOX_PACKAGE_FILES.entrypoint] += `const count = async (sdk, key) => { const next = Number((await sdk.storage.get(key)) ?? '0') + 1; await sdk.storage.set(key, String(next)); return next; };
operations.fetch = async (_input, sdk) => count(sdk, 'fetch');
operations.signed = async (_input, sdk) => count(sdk, 'signed');\n`;
}, { pluginId: ID });

test("B27-PERM-02 BL-701 an operation that reaches a site and one that also sends a secret both run from the install, with no switch turned on", mac, async t => {
  const h = await fixture(t);
  await h.install(sitesPackage());
  const caller = h.projectCaller(), run = async (operation: string) => operate(h.projectClient(), caller, await operationsOf(h.projectClient(), caller, ID), operation, {});
  assert.deepEqual(installRecordIn(h.store).grants, ["network:request", "secret:use", "storage:private"]);
  assert.equal(await run("fetch"), 1);
  assert.equal(await run("signed"), 1);
});

test("B27-PERM-03 BL-701 the SDK projects only what a signed Manifest has no row for", () => {
  const manifest = { permissions: [{ permission: "storage:private", reason: "x" }, { permission: "connections:use", reason: "x" }] } as Pick<PluginManifest, "permissions">;
  const effects = { networkDomains: ["api.example.test"], secretRefs: ["token"], capabilities: ["a.b"], background: ["job"], connections: ["slot"] };
  assert.deepEqual(sandboxProjectedPermissions(manifest, effects).map(row => row.permission), ["network:request", "secret:use", "capabilities:call", "background:start"]);
  assert.ok(sandboxProjectedPermissions(manifest, effects).every(row => !("required" in row)), "a projected row is a plain declaration");
  // An integration's Manifest has only its storage row, so its source account is projected.
  assert.deepEqual(sandboxProjectedPermissions({ permissions: [manifest.permissions[0]!] }, { connections: ["source"] }).map(row => row.permission), ["connections:use"]);
  for (const permission of ["network:request", "secret:use", "capabilities:call", "background:start"]) {
    assert.ok(platformPermissionMeaning(permission) && !platformPermissionMeaning(permission)!.endsWith(permission.split(":")[1]!), permission + " has its own platform words, not a site or secret named after it");
  }
});

test("B27-PERM-04 BL-701 the Runtime counts projected rows in every grant ceiling, grants them at install and drops one an upgrade no longer asks for", async () => {
  const projected = new Map<string, string[]>([["1.0.0", ["network:request"]], ["1.1.0", []]]);
  const definitionOf = (version: string): PluginDefinition => ({ async start() { return { kind: "app", views: [] }; }, async stop() {}, manifest: {
    plugin_uuid: "dcf0a0c0-8a4b-4129-add2-03ddded9efe5", version, name: "Ceiling", kind: "app",
    publisher: { publisher_id: "fixture", signature: "agent-built:ceiling" }, entrypoints: [{ deployment: "local", entrypoint: "./plugin.mjs" }],
    ...(version === "1.0.0" ? {} : { upgrade_compatibility: { compatible_from_versions: ["1.0.0"] } }),
    permissions: [{ permission: "storage:private", reason: "x" }], capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [] } });
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { hostIds: ISOLATED_HOST_IDS,
    permissionDeclarations: definition => projected.get(definition.manifest.version)!.map(permission => ({ permission, reason: "projected" })) });
  const { install } = runtime.install({ definition: definitionOf("1.0.0"), deployment: "local", trust: { level: "unsigned" } });
  assert.deepEqual(runtime.get(install.install_id)!.grants, ["network:request", "storage:private"], "the install holds the projected row");
  assert.throws(() => runtime.grant(install.install_id, ["storage:private", "secret:use"]), { code: "plugin.grant_denied" }, "a row nobody projected is past the ceiling");
  await runtime.upgrade({ install_id: install.install_id, definition: definitionOf("1.1.0") });
  assert.deepEqual(runtime.get(install.install_id)!.grants, ["storage:private"], "the upgrade drops the row its release no longer asks for, instead of refusing");
});

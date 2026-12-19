import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createHostPermissions, createPluginPlatform, DEMO_PROJECT_ID, hostEnabledPlugins, LocalProjectDatabase, seedDemoBoard, servicePermission } from "@molis-ai/molis-work-app-local-host";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import type { PluginDefinition, PluginInstallationClient, PluginInstallationView, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import m_always_on_assert from "node:assert/strict";
import m_always_on_test from "node:test";
import type { PluginDefinition as m_always_on_PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MemoryPluginConsentLedger, MemoryPluginRuntimeRepository, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
// The ordinary built-in plugins. The Host's catalog also ships the official connector drivers, which decision D3 (specs/plugin-specials-demotion
// P6) places in the Home software layer with `runtime: { scope: "home" }`; G2 is about ordinary plugins.
import { PLATFORM_PLUGIN_REGISTRATIONS as SHIPPED_PLUGINS } from "../apps/local-host/dist/plugin-registry.generated.js";
import m_plugin_availability_assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join as m_plugin_availability_join } from "node:path";
import m_plugin_availability_test from "node:test";
import type { PluginDefinition as m_plugin_availability_PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { partitionOwnerFiles, partitionOwnerFilesProbe } from "./fixtures/partition-plugin-fixture-b.js";
import m_registration_not_trust_assert from "node:assert/strict";
import m_registration_not_trust_test from "node:test";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "@molis-ai/molis-work-app-local-host";
import { homeProbe, partitionInstallation, serveHomeRuntime as m_registration_not_trust_serveHomeRuntime } from "./fixtures/home-runtime.js";
import m_route_grants_assert from "node:assert/strict";
import m_route_grants_test from "node:test";
import type { PluginDefinition as m_route_grants_PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { partitionInstallation as m_route_grants_partitionInstallation, serveHomeRuntime as m_route_grants_serveHomeRuntime } from "./fixtures/home-runtime.js";
import { preinstalled, preinstalledEntry } from "./fixtures/preinstalled-fixture.js";
import { preinstallPlan as m_reconcile_plan } from "@molis-ai/molis-work-app-local-host";
import { pluginManifestDigest as m_reconcile_digest, UNINSTALL_PENDING as m_reconcile_pending } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginInstanceRecord as m_reconcile_Record } from "@molis-ai/molis-work-contracts/platform/plugin";

function fixture(t: TestContext, projectId = DEMO_PROJECT_ID, options: { readonly permissionService?: true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "plugin-installations-")), file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), platforms: ReturnType<typeof createPluginPlatform>[] = [];
  // With `permissionService`, the platforms' services ask the Host's one permission service, as a Host's platform does (batch 113 P3), their
  // supervisors the partition's enabled set. Without it, a platform with no Home answers from its installation's grants.
  const permissions = options.permissionService
    ? createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined, beside: () => platforms.map(platform => platform.supervisor) }))
    : undefined;
  if (permissions) t.after(permissions.close);
  t.after(async () => {
    for (const platform of platforms) {
      await platform.closeCoordination();
      for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
    }
    store.close(); rmSync(directory, { recursive: true, force: true });
  });
  const start = async (name: string, declare = true) => {
    const actions = pluginActions(store, projectId);
    const ports = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (id: string) => store.eventCursor(id) };
    const platform = createPluginPlatform({ db: store.db, project_id: projectId, actor_id: "tester", actions, home: null,
      artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
      privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
      ...permissions ? { servicePermits: servicePermission(() => permissions.service, projectId) } : {} });
    platforms.push(platform);
    const id = testPluginUuid(name);
    const read: ActionDefinition = { capability_id: name + ".installations", operation: "query", action: { title: "Installations", description: "Read public installation metadata", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "array" } } };
    let context: PluginStartContext, borrowed: PluginInstallationClient | undefined;
    const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: declare ? [{ permission: "plugins:read", reason: "Read installations in this project" }] : [],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [read] },
      async start(value) { context = value; return { actions: [{ ...read, handle: () => (borrowed ?? value.services!.installations!).list() }] }; },
    };
    const report = await platform.start([preinstalledEntry(platform, definition)]); assert.deepEqual(report.failed, []);
    const installation = () => platform.runtime.list().find(record => record.plugin_id === id)!;
    return { id, platform, definition, installation, get client() { return context!.services!.installations; }, borrow: (client: PluginInstallationClient) => { borrowed = client; },
      read: () => actions.client.invoke({ actor_id: "tester", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, read, {}) as Promise<PluginInstallationView[]> };
  };
  /** The person turns a platform service off for one plugin in this partition, in the permission service (C-09). */
  const turnOff = (pluginId: string, permission: string) => permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: projectId },
    { scope: { kind: "partition", partitionId: projectId }, subjectKey: `plugin:${pluginId}`, capability: capability.service(permission), enabled: false });
  return { start, turnOff };
}

test("SYS-15-I1: shared Runtime installation metadata is current, public and limited to its project", async t => {
  const f = fixture(t), a = await f.start("installation-reader"), b = await f.start("installation-target");
  const other = fixture(t, "another-project"), elsewhere = await other.start("elsewhere");
  const views = await a.read();
  assert.deepEqual(views.map(item => item.name).sort(), ["installation-reader", "installation-target"]);
  assert.deepEqual(Object.keys(views[0]!).sort(), ["install_id", "installation_generation", "name", "plugin_id", "publisher_id", "state"]);
  assert.equal(a.client!.get(elsewhere.installation().install_id), null);
  const before = a.client!.get(b.installation().install_id)!;
  await b.platform.runtime.stop(b.installation().install_id);
  assert.equal(a.client!.get(before.install_id)?.state, "disabled");
  await b.platform.runtime.uninstall(before.install_id, { retain_private_data: true });
  assert.equal(a.client!.get(before.install_id)?.state, "uninstalled");
  assert.ok(!a.client!.list().some(record => record.install_id === before.install_id));
  b.platform.runtime.install({ definition: preinstalled(b.definition), deployment: "local" });
  await b.platform.runtime.start(b.installation().install_id);
  const after = a.client!.get(b.installation().install_id)!;
  assert.equal(after.name, "installation-target"); assert.notEqual(after.installation_generation, before.installation_generation);
  assert.equal(after.state, "running");
});

test("SYS-15-I2: turned off by the person, revoked, foreign and stopped installation readers are refused", async t => {
  // Batch 113 P3 (总规范 §5.9 统筹口径二十四, 统筹 12-05): the reader is handed to every enabled plugin, declared or not, and each read asks the
  // permission service; the person turning plugins:read off for the plugin refuses its reads.
  const asked = fixture(t, DEMO_PROJECT_ID, { permissionService: true }), undeclared = await asked.start("no-reader", false);
  assert.ok(undeclared.client, "handed out without plugins:read in the Manifest");
  await asked.turnOff(undeclared.id, "plugins:read");
  assert.throws(() => undeclared.client!.list(), { code: "plugin.grant_denied" }, "turned off by the person");
  await assert.rejects(undeclared.read(), { code: "plugin.grant_denied" }, "and inside its own action too");
  const f = fixture(t, DEMO_PROJECT_ID, { permissionService: true }), a = await f.start("installation-reader"), b = await f.start("other-reader");
  b.borrow(a.client!); await assert.rejects(b.read(), { code: "actions.forbidden" });
  const other = fixture(t, "another-project"), elsewhere = await other.start("installation-reader");
  elsewhere.borrow(a.client!); await assert.rejects(elsewhere.read(), { code: "actions.forbidden" });
  const captured = a.client!;
  await a.platform.runtime.stop(a.installation().install_id);
  assert.equal(captured.list(), undefined, "BL-411: a stopped activation's reader is refused and, outside every call, throws nothing");
  // Revoked: the person switches plugins:read off for it in the permission service (perm-11b), and it starts again.
  await f.turnOff(a.id, "plugins:read");
  await a.platform.runtime.start(a.installation().install_id);
  assert.throws(() => a.client!.list(), { code: "plugin.grant_denied" });
});


// --- Consolidated from tests/security-invariants-always-on.test.ts ---
{
// S-34 (44B): there is no 常开插件. No declaration makes a plugin one that every project has and nobody can remove: a Manifest that
// still writes `always_on` is refused as an unknown top-level field.
// Shelf, the last one, is a platform part the runtime hosts (`system.shelf`), with no install record to keep or remove.

function definition(extra: Record<string, unknown>): m_always_on_PluginDefinition {
  const manifest = {
    plugin_uuid: "692453e8-b7d9-4512-bea5-22567466e3fb", name: "Stays on",
    publisher: { publisher_id: "someone" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...extra,
  } as PluginManifest;
  return { manifest, async start() { return { views: [] }; }, async stop() {} } as m_always_on_PluginDefinition;
}

m_always_on_test("RAC-386 S-34 a Manifest that writes always_on is refused before installation or consent", async () => {
  const consents = new MemoryPluginConsentLedger();
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS, consents });
  const retired = definition({ always_on: true });
  m_always_on_assert.throws(() => runtime.install({ definition: retired, deployment: "local", grants: [] }),
    { code: "plugin.manifest_invalid", details: { reason: "unknown_field", field: "always_on" } });
  m_always_on_assert.deepEqual(runtime.list(), []);
  m_always_on_assert.deepEqual(consents.consents(retired.manifest.plugin_uuid), []);
  const { install } = runtime.install({ definition: definition({}), deployment: "local", grants: [] });
  await runtime.start(install.install_id);
  m_always_on_assert.deepEqual(consents.consents(install.plugin_id), [], "nothing is agreed to on its behalf");
  await runtime.uninstall(install.install_id);
  m_always_on_assert.equal(runtime.list()[0]!.state, "uninstalled", "no declaration keeps a plugin from being removed");
});

// UPP-19, UPP-29, G2 (decisions 66 and 88 D13): one kind of plugin. Nothing a Manifest can write makes a personal, hidden, dual or
// cross-project plugin again, and no plugin this build ships asks to run anywhere but in each partition that enables it.
m_always_on_test("UPP-19 S-34 a Manifest cannot declare a plugin of another kind, and every shipped plugin runs once in each partition", () => {
  const written = (extra: Record<string, unknown>) => definition(extra).manifest;
  for (const field of ["always_on", "personal", "hidden", "dual_instance", "project_reach"]) {
    m_always_on_assert.throws(() => parsePluginManifest(written({ [field]: true })),
      { code: "plugin.manifest_invalid", details: { reason: "unknown_field", field } }, field);
  }
  m_always_on_assert.throws(() => parsePluginManifest(written({ runtime: { scope: "home", dual_instance: true } })), declarationRefusal(/dual_instance/u, "plugin.manifest_invalid"));
  for (const scope of ["home", "project"]) {
    m_always_on_assert.throws(() => parsePluginManifest(written({ databases: { [scope]: { version: 1, schema: "CREATE TABLE notes (note_id TEXT PRIMARY KEY);" } } })),
      declarationRefusal(new RegExp(`partition.*${scope}`, "u"), "plugin.manifest_invalid"), `databases.${scope}`);
  }
  m_always_on_assert.ok(SHIPPED_PLUGINS.length > 0);
  for (const { package_name, manifest } of SHIPPED_PLUGINS) m_always_on_assert.equal(manifest.runtime, undefined, package_name);
});
}


// --- Consolidated from tests/security-invariants-plugin-availability.test.ts ---
{
m_plugin_availability_test("SYS-15-F4 availability reads owned settings, cannot write, and expires before deferred reads", async t => {
  // A per-partition plugin, with files of its own in its partition (batch 109-3: no Home runtime runs an ordinary plugin).
  const probe = partitionOwnerFilesProbe("availabilityfiles"), pending: Promise<unknown>[] = [];
  const command = { ...probe.writeAction, action: { ...probe.writeAction.action, permissions: [probe.read, probe.write] } };
  let reads = 0;
  const definition: m_plugin_availability_PluginDefinition = { ...probe.definition,
    manifest: { ...probe.definition.manifest, actions: probe.definition.manifest.actions!.map(row => row.capability_id === command.capability_id ? command : row) },
    async start(context) {
      const contribution = await probe.definition.start!(context), files = context.services!.ownerFiles!;
      return { ...contribution, actions: contribution.actions!.map(binding => binding.capability_id !== command.capability_id ? binding : {
        ...binding, availability: () => {
          m_plugin_availability_assert.equal(Buffer.from(files.read("catalog.json")!).toString(), "chosen-model"); reads++;
          pending.push(m_plugin_availability_assert.rejects(files.write(writer => writer.replaceFileAtomic("catalog.json", Buffer.from("illegal"))), { code: "actions.forbidden" }));
          pending.push(Promise.resolve().then(() => m_plugin_availability_assert.throws(() => files.read("catalog.json"), { code: "actions.expired" })));
          return { available: false as const, code: "actions.connection_required", reason: "The chosen model is unavailable" };
        },
      }) };
    },
  };
  // The plugin writes the chosen model into its own files in its own start (no host initializer: PG-103).
  probe.behavior.start = async context => {
    if (context.grants.includes(probe.write)) await context.services!.ownerFiles!.write(writer => writer.replaceFileAtomic("catalog.json", Buffer.from("chosen-model")));
  };
  const entry = { ...probe.entry(), definition };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [entry] } });
  const { root, space } = await partitionOwnerFiles(f, probe), caller = probe.caller(space.project_id);
  const client = f.host.actionClient(space.reference), directory = await client.discover(caller);
  m_plugin_availability_assert.equal(directory.find(row => row.capability_id === command.capability_id)?.availability.available, false);
  await m_plugin_availability_assert.rejects(client.invoke(caller, command, {}), { code: "actions.connection_required" });
  await Promise.all(pending); m_plugin_availability_assert.ok(reads >= 2);
  m_plugin_availability_assert.equal(readFileSync(m_plugin_availability_join(root, "catalog.json"), "utf8"), "chosen-model");
  m_plugin_availability_assert.equal(existsSync(m_plugin_availability_join(root, "documents")), false);
});
}


// --- Consolidated from tests/security-invariants-registration-not-trust.test.ts ---
{
// RAC-565 (specs/archive/repository-anti-corruption/slices/w5-02-registry.md §B1, S-08, S-15): being built in is the Host's start list, the
// generated `apps/local-host/src/plugin-registry.generated.ts` that lists the workspace's own packages. A plugin that is not on it is not made one
// by what it carries: a `registration` export naming a built-in's key, `bundled` and `personal` is never read. Since batch 109 every plugin runs in
// each partition, so these run the plugin in a project. Who may provide under a plugin id (ac-trust T6, S-68) stays one check elsewhere; these
// assert only the result.

/** What a built-in's package exports beside its plugin, as another package could carry it too. */
const todo = PLATFORM_PLUGIN_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("todo"))!;
const carried = { manifest: todo.manifest, bundled: true, personal: true };

m_registration_not_trust_test("RAC-565 S-08 S-15 a plugin off the start list that carries a registration is not on it, is not vouched for, and provides under its own plugin id", { timeout: 60_000 }, async t => {
  const probe = homeProbe("carriesregistration", "1.0.0", "project");
  const { host, request, project } = await m_registration_not_trust_serveHomeRuntime(t, { pluginFixtures: { project: [Object.assign(probe.definition, { registration: carried })] } });
  const one = await project("Carries a registration");
  m_registration_not_trust_assert.equal((await request(`/projects/${one.project_id}/api/plugins/${probe.id}/state`)).status, 200, "it runs in the project, under its own plugin id");
  const { install } = await partitionInstallation(host, one, probe.id);

  m_registration_not_trust_assert.equal(PLATFORM_PLUGIN_REGISTRATIONS.some(entry => entry.manifest.plugin_uuid === probe.id), false, "not on the start list");
  m_registration_not_trust_assert.equal(install.plugin_id, probe.id, "installed under its own plugin id, not the key it carries");

  const actions = (await host.inspectActions({ actor_id: "local:person", project_id: one.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, one.reference))
    .filter(view => view.provider.plugin_id === probe.id);
  m_registration_not_trust_assert.ok(actions.length > 0, "its actions are listed");
  for (const view of actions) {
    m_registration_not_trust_assert.equal(view.provider.provider_id, probe.id, `${view.capability_id} is provided under its own plugin id, not the key it carries`);
    m_registration_not_trust_assert.equal(view.provider.plugin_install_id, install.install_id, `${view.capability_id} reads its own installation's grants`);
  }
});

m_registration_not_trust_test("RAC-565 S-08 S-15 a plugin off the start list under a built-in's plugin id does not start beside it", { timeout: 60_000 }, async t => {
  const probe = homeProbe("takesbuiltinid", "1.0.0", "project");
  const impostor = { ...probe.definition, manifest: { ...probe.definition.manifest, plugin_uuid: todo.manifest.plugin_uuid }, registration: carried };
  const { host, request, personal } = await m_registration_not_trust_serveHomeRuntime(t, { pluginFixtures: { project: [impostor] } });
  const space = await personal([builtinPluginUuid("todo")]);
  // The built-in answers its own routes in the partition; the fixture's never run, and nothing of it is installed beside the built-in.
  const items = `/projects/${space.project_id}/api/plugins/${todo.manifest.plugin_uuid}/items?view=all`;
  const answered = await request(items);
  m_registration_not_trust_assert.equal(answered.status, 200, await answered.clone().text());
  m_registration_not_trust_assert.deepEqual((await answered.json() as { items: unknown[] }).items, [], "Todo's own list");
  const own = await request(`/projects/${space.project_id}/api/plugins/${todo.manifest.plugin_uuid}/state`);
  m_registration_not_trust_assert.equal(own.status, 404, "the fixture's route is not there"); await own.text();
  m_registration_not_trust_assert.equal(probe.contexts.length, 0, "the fixture never started");
  const { platform } = await partitionInstallation(host, space, todo.manifest.plugin_uuid);
  m_registration_not_trust_assert.equal(platform.supervisor.manifest(todo.manifest.plugin_uuid)?.name, todo.manifest.name, "the running plugin is the built-in");
  m_registration_not_trust_assert.deepEqual(platform.runtime.list().filter(record => record.plugin_id === todo.manifest.plugin_uuid).map(record => record.install_id), [todo.manifest.plugin_uuid],
    "one installation under the id, the built-in's");
});
}


// --- Consolidated from tests/security-invariants-route-grants.test.ts ---
{
const OWNER_PERMISSION = "home:write";

/** A plugin whose `owned` route declares a permission the person also holds as owner. Installing grants it; the test takes it away again. */
function ownerNamedRoute() {
  const id = "8933c5f3-fc07-4d2e-8758-a3308673d58b", reached: string[] = [];
  const definition: m_route_grants_PluginDefinition = { manifest: { plugin_uuid: id, name: "Owner route",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: OWNER_PERMISSION, reason: "A route that names one of the person's own permissions" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    routes: [{ route_id: "open", method: "GET", path: "/open" }, { route_id: "owned", method: "POST", path: "/owned", permission: OWNER_PERMISSION }] },
  async start() {
    return { routes: ["open", "owned"].map(route_id => ({ route_id, handle() { reached.push(route_id); return { status: 200, body: { route_id } }; } })) };
  } };
  return { id, definition, reached };
}

// Batch 109-3: no Home runtime runs an ordinary plugin; every plugin runs in each partition it is in, and the personal space is the partition
// `personal`. The case that ran on a Home instance runs in the personal space's partition, beside an ordinary project's.
for (const scope of ["personal", "project"] as const) {
  m_route_grants_test(`S-15 a route whose permission the person also holds as owner is refused while the installation behind it lacks that grant (${scope})`, { timeout: 60_000 }, async t => {
    const probe = ownerNamedRoute();
    const { host, request, project, personal } = await m_route_grants_serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
    const current = scope === "project" ? await project("Owner permission on a route") : await personal();
    const prefix = `/projects/${current.project_id}/api/plugins/${probe.id}`;
    const open = await request(`${prefix}/open`);
    m_route_grants_assert.equal(open.status, 200, await open.clone().text());
    m_route_grants_assert.deepEqual(probe.reached, ["open"], "the plugin runs and this entry dispatches its routes");

    // Installing granted the route's permission with the rest (install means grant). An installation the person switched it off for in the
    // permission service (perm-11b) is refused the route at admission, whatever the caller holds; switched back on, the same route answers.
    const regrant = async (held: boolean) => {
      const partition = await m_route_grants_partitionInstallation(host, current, probe.id);
      await partition.regrant(held ? [...new Set([...partition.install.grants, OWNER_PERMISSION])] : partition.install.grants.filter(permission => permission !== OWNER_PERMISSION));
    };
    await regrant(false);
    const refused = await request(`${prefix}/owned`, { method: "POST", body: {} });
    m_route_grants_assert.deepEqual([refused.status, (await refused.json() as { code: string }).code], [403, "actions.forbidden"]);
    m_route_grants_assert.deepEqual(probe.reached, ["open"], "the refused route never reached the plugin");
    await regrant(true);
    const granted = await request(`${prefix}/owned`, { method: "POST", body: {} });
    m_route_grants_assert.equal(granted.status, 200, await granted.clone().text());
    m_route_grants_assert.deepEqual(probe.reached, ["open", "owned"]);
  });
}
}

// 129-6 ②: reconciling the release's list with a Home's install table, worked out from the list and the rows alone (`preinstallPlan`).
const m_reconcile_manifest = (plugin_uuid: string): PluginManifest => ({ plugin_uuid, name: "Listed", entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } });
const m_reconcile_entry = (plugin_uuid: string, digest: string) => ({ plugin_uuid, package_digest: digest.repeat(64), manifest: m_reconcile_manifest(plugin_uuid),
  manifest_digest: m_reconcile_digest(m_reconcile_manifest(plugin_uuid)) });
const m_reconcile_row = (plugin_id: string, extra: Partial<m_reconcile_Record> = {}): m_reconcile_Record => ({
  install_id: plugin_id, installation_generation: "g", plugin_id, publisher_id: "", manifest_digest: m_reconcile_digest(m_reconcile_manifest(plugin_id)), deployment: "local",
  selected_entrypoint: "./index.mjs", grants: [], execution: "sandbox", state: "installed", recovery_count: 0, last_error_code: null,
  installed_at: "2026-12-18T00:00:00.000Z", updated_at: "2026-12-18T00:00:00.000Z", uninstalled_at: null, retain_private_data: true, package_source: "release", ...extra,
});
const m_reconcile_kinds = (steps: ReturnType<typeof m_reconcile_plan>) => steps.map(step => [step.kind, "entry" in step ? step.entry.plugin_uuid : step.record.plugin_id]);
const m_reconcile_A = "1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a01", m_reconcile_B = "1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a02";

test("129-6 S-34 what the person uninstalled stays uninstalled across releases, an unfinished uninstall included", () => {
  const list = [m_reconcile_entry(m_reconcile_A, "a"), m_reconcile_entry(m_reconcile_B, "b")];
  const rows = [m_reconcile_row(m_reconcile_A, { state: "uninstalled", package_digest: "0".repeat(64) }),
    m_reconcile_row(m_reconcile_B, { state: "uninstalled", last_error_code: m_reconcile_pending })];
  assert.deepEqual(m_reconcile_kinds(m_reconcile_plan(list, rows)), [["uninstalled", m_reconcile_A], ["uninstalled", m_reconcile_B]]);
});

test("129-6 S-75 a package on a UUID a later release ships, which no release's list installed, is someone else's: it is never replaced", () => {
  const steps = m_reconcile_plan([m_reconcile_entry(m_reconcile_A, "a")], [m_reconcile_row(m_reconcile_A, { package_digest: "f".repeat(64), package_source: undefined })]);
  assert.deepEqual(m_reconcile_kinds(steps), [["conflict", m_reconcile_A]]);
});

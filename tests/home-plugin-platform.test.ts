import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, openHomePluginStore, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base";
import { type ActionDefinition, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { inDirectoryPass } from "@molis-ai/molis-work-kernel";
import { currentReadCheckGeneration, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { watchSelfRefresh, homeProbe, partitionInstallation, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";

// Batch 109-3: a test fixture is a partition plugin. It runs as its own instance in each project it is reached in, with the grants its install
// gave it (install means grant); the Home's runtime runs only the Host's own surfaces and takes no fixture. The Home-only cases (a Home caller
// with no project, Home actions and scenes, a fixture's Home library and Home store names) went with that runtime.

test("W3-06-F-01 W3-06-F-02 concurrent discovery, scenes and HTTP share one start in a project, and a route runs in the project its path names", { timeout: 60_000 }, async t => {
  const probe = homeProbe("homeprobe", "1.0.0", "project");
  const { host, origin, request, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const one = await project("First"), two = await project("Second");
  const caller = person([...probe.permissions], one.project_id), prefix = (space: { project_id: string }) => `/projects/${space.project_id}`;
  await Promise.all([host.actionClient(one.reference).discover(caller), host.sceneClient(one.reference).discoverScenes(caller), request(`${prefix(one)}/api/plugins/${probe.id}/state`)]);
  assert.equal(probe.contexts.length, 1, "all entrypoints share one start of the project's instance");
  const { install } = await partitionInstallation(host, one, probe.id);
  assert.deepEqual([...install.grants].sort(), [...probe.permissions].sort(), "installing granted what the fixture declares");
  const offered = (await host.actionClient(one.reference).discover(caller)).find(action => action.capability_id === probe.state.capability_id)!;
  assert.equal(offered.provider.plugin_install_id, install.install_id);
  await assert.rejects(host.actionClient(one.reference).invoke(person([], one.project_id), probe.state, {}), { code: "actions.forbidden" });
  assert.equal(await host.actionClient(one.reference).invoke(caller, probe.project, {}), one.project_id);
  assert.equal(await host.actionClient(two.reference).invoke(person(probe.permissions, two.project_id), probe.project, {}), two.project_id);
  assert.equal(probe.contexts.length, 2, "the second project runs its own instance; the first is not started again");
  const scenes = await host.sceneClient(one.reference).discoverScenes(caller);
  assert.ok(scenes.some(view => view.provider.plugin_id === probe.id && view.availability.available), "its scenes are offered in the project");
  const saved = await request(`${prefix(one)}/api/plugins/${probe.id}/save`, { method: "POST", body: { text: "first only" } });
  assert.equal(saved.status, 200, await saved.clone().text());
  for (const [space, value] of [[one, "first only"], [two, null]] as const) {
    const inside = await request(`${prefix(space)}/api/plugins/${probe.id}/state?project_id=forged`, { headers: { referer: `${origin}${prefix(space)}` } });
    assert.equal(inside.status, 200, await inside.clone().text());
    assert.deepEqual(await inside.json(), { value, project_id: space.project_id }, "the path names the project, never the query; each partition keeps its own value");
  }
  const plain = await request(`/api/plugins/${probe.id}/state?project_id=${one.project_id}`);
  assert.notEqual(plain.status, 200, "a query field does not manufacture project authority");
  await plain.text();
});

test("W3-06-F-02 a plugin consumes Host actions with its real identity in its own project; presented in another project that caller is refused", async t => {
  const probe = homeProbe("homeidentity", "1.0.0", "project");
  const identity: ActionDefinition<Record<string, never>, { plugin_id: string; install_id: string; actor_id: string; project_id: string | null }> = {
    capability_id: "fixture.host.identity", operation: "query", action: { title: "Host identity", description: "Reads the Host-bound caller",
      kind: "query", effect: "read", scope: "project", audiences: ["plugin"], permissions: [probe.permissions[1]!], subject_kinds: [], input_schema: { type: "object" } },
  };
  probe.definition.manifest = { ...probe.definition.manifest, capabilities: { provides: [] } };
  const { host, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const one = await project("Identity"), two = await project("Elsewhere");
  let captured: HostPluginCaller | undefined, calls = 0;
  for (const space of [one, two]) t.after(host.actionRegistry(space.reference).registerProvider({ provider: { provider_id: "platform", title: "Molis Work", kind: "system" },
    definitions: [identity], handlers: [{ ...identity, handle(context) {
      calls++; captured = context.host_plugin; assert.ok(captured);
      return { plugin_id: captured.plugin_id, install_id: captured.install_id, actor_id: captured.actor_id, project_id: captured.project_id };
    } }] }));
  const { install } = await partitionInstallation(host, one, probe.id).catch(async () => {
    await host.actionClient(one.reference).discover(person(probe.permissions, one.project_id));
    return partitionInstallation(host, one, probe.id);
  });
  const actions = probe.contexts.at(-1)!.services!.actions!;
  assert.deepEqual(await actions.invoke(identity, {}), { plugin_id: probe.id, install_id: install.install_id, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: one.project_id });
  const caller = captured; assert.ok(caller);
  const before = calls;
  await assert.rejects(host.actionClient(two.reference).invoke({ actor_id: caller.actor_id, project_id: two.project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: caller.plugin_id }, permissions: [],
    plugin_install_id: caller.install_id, host_plugin: caller }, identity, {}), { code: "host.plugin_caller_mismatch" });
  assert.equal(calls, before, "the other project's handler never ran");
});

test("W3-06-F-01 a fixture marked as an installed code package and one that takes a shipped plugin's identity never start in a project", async t => {
  // A fixture under a shipped plugin's identity: the project runs the shipped plugin, never the fixture's code.
  const imposterProbe = homeProbe("imposterprobe", "1.0.0", "project"), builtin = PAGE_REGISTRATIONS[0]!;
  const imposter = { ...imposterProbe.definition, manifest: { ...imposterProbe.definition.manifest, plugin_uuid: builtin.manifest.plugin_uuid } };
  const served = await serveHomeRuntime(t, { pluginFixtures: { project: [imposter] } }), space = await served.project("Imposter fixture");
  await Promise.resolve().then(() => served.host.actionClient(space.reference).discover(person([], space.project_id))).catch(() => undefined);
  assert.equal(imposterProbe.contexts.length, 0, "the fixture under a shipped plugin's identity never ran");
  // A fixture is code the Host runs itself: one marked `execution: "sandbox"` (an installed code package, which runs in the ExtensionHost,
  // never in the Host's process) is refused when the project's plugins are assembled, before it starts.
  const probe = homeProbe("boxedprobe", "1.0.0", "project"), home = await mkdtemp(join(tmpdir(), "boxed-fixture-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [{ ...probe.definition, execution: "sandbox" }] } });
  try {
    const withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    const created = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "Boxed fixture", actor_id: "test-user" }));
    const reference = molisWorkHostProjectReference({ databasePath: created.database_path, projectId: created.project_id });
    await assert.rejects(async () => await host.actionClient(reference).discover(person([], created.project_id)), new RegExp(probe.id + ".*sandbox", "u"));
    assert.equal(probe.contexts.length, 0, "the fixture marked as a code package never ran in the Host's process");
  } finally {
    // The Host cannot assemble that project's plugins to release them either; it says so, with the same reason.
    await host.close().catch((error: unknown) => assert.match(JSON.stringify(error, Object.getOwnPropertyNames(error)) + String((error as AggregateError).errors ?? ""), new RegExp(probe.id + ".*sandbox|项目插件", "u")));
    await rm(home, { recursive: true, force: true });
  }
});

test("W3-06-F-02 local web discovers a scene-only installation in its project by actual scope and current grants", { timeout: 60_000 }, async t => {
  const probe = homeProbe("home-scene", "1.0.0", "project"), original = probe.definition.start;
  for (const scene of probe.scenes) Object.assign(scene, { result_type: "molis.behavior-recommendation.v1",
    result_schema: { type: "object", properties: { suggested_behavior_ids: { type: "array", items: { type: "string", enum: ["keep"] } } } } });
  probe.definition.manifest = { ...probe.definition.manifest, actions: [], routes: [] };
  probe.definition.start = async context => { const contribution = await original(context); return { action_scenes: contribution.action_scenes }; };
  const { host, request, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const one = await project("Scene scope");
  const catalog = async () => {
    const reply = await request(`/projects/${one.project_id}/api/functions/catalog`);
    assert.equal(reply.status, 200, await reply.clone().text());
    return (await reply.json()).catalog.destinations as Array<{ destination_id: string; provider_id?: string; availability?: { available: boolean } }>;
  };
  await catalog();
  const { install, regrant } = await partitionInstallation(host, one, probe.id);
  const offered = await catalog();
  assert.ok(probe.scenes.every(scene => offered.some(row => row.destination_id === scene.scene_id && row.provider_id === install.plugin_id && row.availability?.available !== false)));
  await regrant(["storage:private"]);
  assert.ok(!(await catalog()).some(row => probe.scenes.some(scene => scene.scene_id === row.destination_id) && row.availability?.available !== false),
    "no scene can borrow a grant the installation no longer holds");
});

test("W3-06-F-07 a project instance's operations keep POST protection, revision and their route's upload limit, and an uninstalled one answers none", { timeout: 60_000 }, async t => {
  const entries: HostLogEntry[] = [];
  t.after(captureHostLog(entries));
  const probe = homeProbe("homeprobe", "1.0.0", "project");
  const panel = { contribution_id: probe.id + ".panel", kind: "embedded" as const, label: "Panel", slots: [] };
  probe.definition.manifest = { ...probe.definition.manifest, ui: { contributions: [panel.contribution_id], views: [{ view_id: "panel", slot: "island", title: "Panel" }] } };
  const start = probe.definition.start;
  probe.definition.start = async context => ({ ...await start(context), views: [{ descriptor: panel }] });
  const { home, host, request, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const one = await project("Operations"), prefix = `/projects/${one.project_id}`;
  const route = (operation: string) => `${prefix}/api/plugins/${probe.id}/${operation}`;
  assert.equal((await request(route("state"))).status, 200);
  const { platform, install } = await partitionInstallation(host, one, probe.id);
  for (const operation of ["restart", "release-quarantine", "upgrade"]) {
    assert.equal((await request(route(operation))).status, 405, operation);
    assert.equal((await request(route(operation), { method: "POST", body: {}, authorized: false })).status, 403, operation);
  }
  // Switching off, on and retrying are the project's 插件 doors (`plugins.installed.*`), never a plugin route, even when a Manifest reuses the path.
  for (const operation of ["disable", "enable", "retry"]) {
    for (const input of [{}, { method: "POST", body: {} }]) {
      const refused = await request(route(operation), input);
      assert.equal(refused.status, 404, operation); await refused.text();
    }
  }
  assert.equal(platform.runtime.get(install.install_id).installation_generation, install.installation_generation, "refused requests change nothing");
  assert.equal((await request(route("not-declared"))).status, 404);
  // An unregistered global URL keeps the catalog's project-required answer; a real project's unknown plugin route is 404.
  const notInstalled = await request("/api/plugins/9a903d36-2794-4606-886d-299f0c0e6422/restart", { method: "POST", body: {} });
  assert.deepEqual([notInstalled.status, await notInstalled.json()], [400, { error: pageText("zh")("workbench.project-navigation.choose-molis-work-project-first"), code: "actions.project_required", text_key: "workbench.project-navigation.choose-molis-work-project-first" }]);
  assert.equal((await request(`${prefix}/api/plugins/9a903d36-2794-4606-886d-299f0c0e6422/restart`, { method: "POST", body: {} })).status, 404);
  const count = watchSelfRefresh(t, home, one.project_id);
  const revision = await count(probe.id);
  // A project route without its own limit reads every plugin route's default, 12 MiB, as the Home's did (batch 109, user 2026-11-28).
  const big = await request(route("save"), { method: "POST", body: { text: "x".repeat(1_100_000) } });
  assert.equal(big.status, 200, await big.clone().text());
  // The Host makes the plugin's pages in this project read again after its completed command, as it did a Home instance's; the probe's
  // own handler never calls `services.ui.invalidate` (batch 109, user 2026-11-28).
  const saved = await count(probe.id);
  assert.notEqual(saved, revision, "a completed command moves the revision");
  assert.equal((await request(route("state"))).status, 200);
  assert.equal(await count(probe.id), saved, "a query moves no revision");
  const invalid = await request(route("save"), { method: "POST", body: {} });
  assert.equal(invalid.status, 400, await invalid.clone().text());
  assert.equal(await count(probe.id), saved, "a refused command moves no revision");
  const oversized = await request(route("save"), { method: "POST", body: { text: "x".repeat(12 * 1024 * 1024) } });
  assert.equal(oversized.status, 413);
  assert.equal(await count(probe.id), saved, "the refused upload moves no revision");
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("note")!.length, 1_100_000, "the refusals write nothing");
  // W3-06-F-06/W3-06-F-07: an uninstalled installation's routes answer nothing and cannot restart or reinstall it.
  const old = probe.contexts.at(-1)!;
  await platform.runtime.stop(install.install_id);
  await platform.runtime.uninstall(install.install_id, { retain_private_data: true });
  const facts = platform.runtime.list();
  assert.equal(platform.runtime.get(install.install_id).state, "uninstalled");
  for (const operation of ["state", "restart", "retry", "enable"]) {
    const refused = await request(route(operation), operation === "state" ? {} : { method: "POST", body: {} });
    assert.equal(refused.status, 404, `${operation}: ${await refused.clone().text()}`);
    await refused.text();
  }
  // BL-411: outside every call the uninstalled activation's handles are refused and throw nothing: the write gives undefined, the call never answers.
  assert.equal(old.services!.storage!.set("note", "after uninstall"), undefined);
  assert.equal(await within(old.services!.actions!.invoke(probe.save, { text: "after uninstall" })), PENDING);
  assert.deepEqual(platform.runtime.list(), facts, "lookup and rejected control requests preserve grants, generation, state and install facts");
});

// Images ran in the Home and borrowed a project's permissions through the project's path; since batch 108 it runs in each project it is
// added to, so the project's own instance answers and its grants are that installation's.
test("W5-01-HPR-01 a partition route answers in the project its path names and loses revoked grants", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Project-only route grants", [builtinPluginUuid("images")]);
  const plugin = "9be7b865-e8f0-45b5-9a69-56d79237ad94", root = `/api/plugins/${plugin}`;
  const scoped = `/projects/${project.project_id}${root}`;
  const missing = await f.request(scoped + "/jobs", { method: "POST", body: {} });
  assert.equal(missing.status, 400, await missing.clone().text());
  assert.equal((await missing.json()).code, "actions.input_invalid", "the legitimate project route reaches its action input validation");
  const personal = await f.request(root + `/jobs?project_id=${project.project_id}`, { method: "POST", body: {} });
  assert.notEqual(personal.status, 200, "a query field cannot establish trusted project context");
  await personal.text();
  assert.deepEqual(await (await f.request(scoped + "/jobs")).json(), { items: [], next_cursor: null });
  const { install, regrant } = await partitionInstallation(f.host, project, plugin);
  await regrant(install.grants.filter(permission => permission !== "images:generate"));
  const denied = await f.request(scoped + "/jobs", { method: "POST", body: {} });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, "actions.forbidden", "a live installation cannot lend a revoked permission");
  assert.equal((await f.request(scoped + "/connections")).status, 200, "the remaining read grant still works");
  assert.deepEqual(await (await f.request(scoped + "/jobs")).json(), { items: [], next_cursor: null });
});

// AVC-1 AVC-3 AVC-8 (P line, 113): a listing keeps what it read of an installation's record for the next listing until something is written. A revoke, an uninstall and a reinstall under the same UUID are such writes (a switch-off in a
// project: AVC-2 in action-directory-installation; a version switch: AVC-6 in security-invariants-installed-database-upgrade): the listing right
// after shows what is now true, in this project and in another that runs the same plugin, and a call is refused or let through as it is now.
test("AVC-1 AVC-3 AVC-8 a listing made before a revoke, an uninstall or a reinstall lets no later call through, in any project", { timeout: 90_000 }, async t => {
  const probe = homeProbe("avcprobe", "1.0.0", "project");
  const { host, request, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const one = await project("Kept listing"), two = await project("Same plugin elsewhere");
  for (const space of [one, two]) assert.equal((await request(`/projects/${space.project_id}/api/plugins/${probe.id}/state`)).status, 200);
  const save = (space: typeof one) => {
    const client = host.actionClient(space.reference), caller = person(probe.permissions, space.project_id);
    const listed = async () => (await client.discover(caller)).find(view => view.capability_id === probe.save.capability_id)?.availability.available === true;
    return { listed, warm: async () => { await listed(); return listed(); }, call: (text: string) => client.invoke(caller, probe.save, { text }) };
  };
  const inOne = save(one), inTwo = save(two);
  // What another project's listing must show: its own installation's grants, read now.
  const writableInTwo = async () => (await partitionInstallation(host, two, probe.id)).install.grants.includes("avcprobe:write");

  // AVC-1: the write permission taken back.
  assert.equal(await inOne.warm(), true);
  assert.equal(await inTwo.warm(), true);
  const { platform, install, regrant } = await partitionInstallation(host, one, probe.id);
  await regrant(install.grants.filter(permission => permission !== "avcprobe:write"));
  assert.equal(await inOne.listed(), false, "the next listing sees the revoke");
  await assert.rejects(inOne.call("after revoke"), { code: "actions.plugin_permission" });
  // AVC-8: the same plugin in another project lists what its own installation now holds, not what the warm listing there kept.
  assert.equal(await inTwo.listed(), await writableInTwo(), "another project's listing reads the row as it is now");
  await regrant(install.grants);
  assert.equal(await inOne.warm(), true, "and sees the grant given back");
  assert.equal(await inTwo.warm(), true);

  // AVC-3: uninstalled.
  await platform.runtime.stop(install.install_id);
  await platform.runtime.uninstall(install.install_id, { retain_private_data: true });
  assert.equal(await inOne.listed(), false, "the next listing sees the uninstall");
  await assert.rejects(inOne.call("after uninstall"), { code: "actions.missing" });

  // AVC-8: installed again under the same UUID (a new installation of the same plugin): the listing after it offers it again, and the call
  // goes to the new installation; the listings warmed while it was gone keep nothing past the install.
  assert.equal(await inOne.warm(), false);
  platform.runtime.install({ definition: probe.definition, deployment: "local", grants: [...install.grants] });
  assert.equal((await platform.supervisor.restart(probe.id)).status, "running");
  assert.equal(await inOne.listed(), true, "the next listing sees the reinstall");
  await inOne.call("after reinstall");
});

// AVC-1 (P line, 113; batch 129): a revoke written straight into the Home's install table, through no repository and so moving no stamp of
// ours, is seen by the next listing (the records are checked against SQLite's own change counters) and refused at the gate.
test("AVC-1 a revoke that moves no stamp leaves the next listing and is refused at the gate", { timeout: 90_000 }, async t => {
  const probe = homeProbe("avcprobe", "1.0.0", "project");
  const { home, host, request, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const one = await project("Unstamped revoke");
  assert.equal((await request(`/projects/${one.project_id}/api/plugins/${probe.id}/state`)).status, 200);
  const client = host.actionClient(one.reference), caller = person(probe.permissions, one.project_id);
  const listed = async () => (await client.discover(caller)).find(view => view.capability_id === probe.save.capability_id)?.availability.available === true;
  assert.equal(await listed(), true); assert.equal(await listed(), true);
  const { install } = await partitionInstallation(host, one, probe.id);
  const store = openHomePluginStore(home);
  try {
    const stamp = currentReadCheckGeneration();
    const row = store.db.prepare("SELECT record_json FROM plugin_runtime_installs WHERE install_id = ?").get(install.install_id) as { record_json: string };
    const stored = JSON.parse(row.record_json) as PluginInstanceRecord;
    assert.ok(stored.grants.includes("avcprobe:write"));
    store.db.prepare("UPDATE plugin_runtime_installs SET record_json = ? WHERE install_id = ?")
      .run(JSON.stringify({ ...stored, grants: stored.grants.filter(permission => permission !== "avcprobe:write") }), install.install_id);
    assert.equal(currentReadCheckGeneration(), stamp, "the write went through no repository and moved no stamp");
    assert.equal(await listed(), false, "the warm listing no longer offers it");
    await assert.rejects(client.invoke(caller, probe.save, { text: "unstamped revoke" }), { code: "actions.plugin_permission" });
  } finally { store.db.close(); }
});

// AVC-7 (P line, 113): what a listing keeps of the install table is handed out frozen, the list copied, so no caller changes it for the next; a
// connection that is closed keeps nothing and refuses as it would have, and a connection opened again on the same table reads its rows afresh.
test("AVC-7 kept installation records are frozen, a closed connection refuses, and a reopened one reads afresh", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-avc7-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const at = "2026-12-03T00:00:00.000Z";
  const record = (install_id: string, grants: string[]): PluginInstanceRecord => ({ install_id, installation_generation: "generation-1",
    plugin_id: "5b0c8a3e-7f5e-4d8a-9c1e-2f3a4b5c6d7e", publisher_id: "local", manifest_digest: "digest", deployment: "local", selected_entrypoint: "main", grants, execution: "host", state: "running", recovery_count: 0,
    last_error_code: null, installed_at: at, updated_at: at, uninstalled_at: null, retain_private_data: true });
  const first = openHomePluginStore(home);
  pluginInstallRecords(first.db).save(record("install-a", ["notes:read"]));
  const rows = pluginInstallRecords(first.db), listed = () => inDirectoryPass(() => rows.list());
  listed(); listed();

  const given = listed();
  given.length = 0;
  assert.equal(listed().length, 1, "a caller emptying the list it was given empties only its copy");
  const kept = listed()[0]!;
  assert.ok(Object.isFrozen(kept) && Object.isFrozen(kept.grants), "a kept record is frozen through");
  assert.throws(() => { (kept.grants as string[]).push("notes:write"); }, TypeError);
  assert.throws(() => { (kept as { state: string }).state = "crashed"; }, TypeError);
  assert.deepEqual(inDirectoryPass(() => rows.get("install-a"))?.grants, ["notes:read"], "the next listing reads what the table holds");

  // A row written on another connection to the same table, then the first connection closed: nothing kept for it is answered.
  const second = openHomePluginStore(home);
  new SqlitePluginRuntimeRepository(second.db).save(record("install-b", []));
  first.db.close();
  assert.throws(() => listed(), (error: unknown) => error instanceof Error && ((error as { code?: string }).code === "ERR_INVALID_STATE" || /not open|closed/i.test(error.message)), "a closed connection refuses a listing");
  assert.throws(() => inDirectoryPass(() => rows.get("install-a")), (error: unknown) => error instanceof Error && ((error as { code?: string }).code === "ERR_INVALID_STATE" || /not open|closed/i.test(error.message)), "and one record's read");
  const reopened = pluginInstallRecords(second.db);
  assert.deepEqual(inDirectoryPass(() => reopened.list()).map(row => row.install_id).sort(), ["install-a", "install-b"], "a connection opened again reads afresh");
  second.db.close();
});

import { projectInstallation } from "./fixtures/installed-package-host.js";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard, servicePermission } from "@molis-ai/molis-work-app-local-host/testing";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { PLUGIN_PACKAGE_FILES, PLUGIN_PROJECTS_EXIST_PERMISSION, type PluginDefinition, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginProjectsClient } from "@molis-ai/molis-work-plugin-runtime";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginControlActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { packageAuthor, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, codeBundle } from "./fixtures/code-package.js";
import { sandboxTimeout, operationsOf, person, ref } from "./fixtures/home-sandbox.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { projectsProbe } from "./fixtures/plugin-projects.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

/** An offered action by the last part of its id (`notes.list` for `<plugin>.notes.list`): a code package's actions carry no `local_id`. */
const operate = (client: ActionClient, caller: ActionCallContext, views: readonly ActionView[], name: string, input: unknown) => {
  const view = views.find(item => item.capability_id.endsWith('.' + name));
  assert.ok(view, `${name} is offered`);
  return client.invoke(caller, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input);
};

// S-96 (BL-680, 用户 2026-10-26 弹窗决定): `services.projects` tells a plugin, for project ids it passes in, whether each is still a project of
// this Home, to a plugin the permission service lets use `projects:exist` (a read service: its space's default), and says nothing else.

/** The probe runs in each partition, as a member of its main-library group instance (batch 109-3): it is granted, and asked, in one project. */
async function started(t: Parameters<typeof serveHomeRuntime>[0], probe = projectsProbe()) {
  const served = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const space = await served.project("S-96 asking project");
  const grant = (permissions: readonly string[] = probe.permissions) => grantPartitionFixture(served.host, space, probe.id, permissions);
  const granted = await grant(), action = served.host.actionClient(space.reference);
  const remove = async (projectId: string) => {
    const response = await served.request(`/api/settings/projects/${projectId}/delete`, { method: "POST", body: { delete_confirmed: true, idempotency_key: `delete-${projectId}` } });
    assert.equal(response.status, 200, await response.clone().text());
  };
  return { ...served, ...granted, space, grant, probe, remove, exist: (ids: string[]) => action.invoke({ ...probe.caller(), project_id: space.project_id }, probe.exist, { ids }) as Promise<Record<string, boolean>> };
}

const manifestWithout = (declared: boolean): PluginManifest => ({ plugin_uuid: "fdf0798f-1e50-467a-b8e8-5ee08b3756c9", name: "projectsunit",
  publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: declared ? [{ permission: PLUGIN_PROJECTS_EXIST_PERMISSION, reason: "Ask" }] : [],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [] });
const gate = { assertActive() {}, requireGrant() {} };

/** The fixture code package, whose list action answers what `services.projects` says for `ids` (or the input's), or the code of its refusal. */
function projectsPackage(ids: readonly string[]) {
  return codeBundle(packageAuthor(), (files, manifest) => {
    manifest.permissions.push({ permission: PLUGIN_PROJECTS_EXIST_PERMISSION, reason: "Ask" });
    const list = manifest.actions!.find(action => action.capability_id === PACKAGE_ACTIONS.list)!;
    (list.action as { input_schema: unknown }).input_schema = { type: "object", properties: { ids: { type: "array", items: { type: "string" }, maxItems: 201 } }, required: [] };
    files[PLUGIN_PACKAGE_FILES.entry] = `export default {
  start(context) {
    const projects = context.services.projects;
    return { views: [], actions: [
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1, handle: async (_caller, input) => {
        try { return [{ id: "answer", text: JSON.stringify(await projects.exist(input.ids ?? ${JSON.stringify(ids)})) }]; }
        catch (error) { return [{ id: "denied", text: error.code ?? String(error) }]; } } },
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.add)}, version: 1, handle: () => true },
    ] };
  },
};\n`;
  });
}

// Batch 113 P3 (统筹 12-05 裁定 5): a read service is given to every plugin enabled in the space and asked of the permission service on
// every call, so a plugin that does not declare `projects:exist` is answered on its partition's default (was: given no service, and the
// client refused it with `plugin.projects_permission_undeclared`). A refusal from the permission service still refuses.
test("S-96 RAC-1060 a plugin that does not declare projects:exist is answered on its partition's default, and a refused grant still refuses", async t => {
  const none = projectsProbe("projectsnone", false), served = await serveHomeRuntime(t, { pluginFixtures: { project: [none.entry()] } });
  const space = await served.project("S-96 undeclared");
  await grantPartitionFixture(served.host, space, none.id);
  assert.deepEqual(Object.keys(none.contexts.at(-1)!.services!.projects!), ["exist"], "the service has one method");
  assert.deepEqual(await none.client().exist([space.project_id]), { [space.project_id]: true });
  const port = { existing: async () => new Set(["kept"]) };
  assert.deepEqual(await createPluginProjectsClient(port, gate).exist(["kept"]), { kept: true });
  const refused = { assertActive() {}, requireGrant() { throw new ActionError("actions.forbidden", "refused", { text_key: "", kind: "forbidden" }); } };
  await assert.rejects(createPluginProjectsClient(port, refused).exist(["kept"]), { code: "actions.forbidden" });
});

// User decision 12-05 「同空间默认能问」 keeps `projects:exist` on the space's default; what it never widens: the person turning it off for
// the plugin in the space still refuses (C-09, C-11 a narrowing holds), and a plugin of another Home (one Home is one account) is never told
// this Home's projects: the id reads as not a project there (C-11).
test("S-96 RAC-1060 the person turning projects:exist off still refuses, and a plugin of another Home or account is not told this Home's projects", async t => {
  const asking = projectsProbe("projectsoff", false), served = await serveHomeRuntime(t, { pluginFixtures: { project: [asking.entry()] } });
  const space = await served.project("S-96 turned off");
  await grantPartitionFixture(served.host, space, asking.id);
  assert.deepEqual(await asking.client().exist([space.project_id]), { [space.project_id]: true }, "the space's default answers first");
  await served.host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: space.project_id },
    { scope: { kind: "partition", partitionId: space.project_id }, subjectKey: pluginSubjectKey(asking.id), capability: capability.service(PLUGIN_PROJECTS_EXIST_PERMISSION), enabled: false });
  await assert.rejects(asking.client().exist([space.project_id]), (error: { code?: string }) => error.code === "plugin.grant_denied" || error.code === "actions.plugin_permission" || error.code === "actions.forbidden",
    "the person's narrowing refuses with no answer");
  const outsider = projectsProbe("projectselsewhere", false), elsewhere = await serveHomeRuntime(t, { pluginFixtures: { project: [outsider.entry()] } });
  const theirs = await elsewhere.project("S-96 another Home");
  await grantPartitionFixture(elsewhere.host, theirs, outsider.id);
  assert.deepEqual(await outsider.client().exist([space.project_id, theirs.project_id]), { [space.project_id]: false, [theirs.project_id]: true },
    "another Home's plugin hears nothing of this Home's project");
});

// Batch 113 P3: `projects:exist` is a read service in the Host's service table, so a declaring plugin enabled in the partition is answered
// on the partition's default, with no separate grant (was: refused until granted).
test("S-96 RAC-1061 a plugin that declares projects:exist is answered on its partition's default, without a separate grant", async t => {
  // No allow for it is stored anywhere (the install consent stores only held services): the partition's default answers.
  const f = await started(t), project = await f.project("S-96 grant");
  const rows = await f.host.permissions!.service.listGrants({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: f.space.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] },
    { subjectKey: pluginSubjectKey(f.probe.id), capabilityPrefix: capability.service(PLUGIN_PROJECTS_EXIST_PERMISSION) }, { page_size: 10 });
  assert.deepEqual(rows.items, [], "no separate grant of projects:exist");
  assert.deepEqual(await f.probe.client().exist([project.project_id]), { [project.project_id]: true });
  assert.deepEqual(await f.exist([project.project_id]), { [project.project_id]: true }, "the plugin's action that names it is admitted on the same answer");
});

test("S-96 RAC-1062 the answer is one yes or no for each id asked, with nothing else and no id that was not asked", async t => {
  const f = await started(t), kept = (await f.project("S-96 kept")).project_id, gone = (await f.project("S-96 gone")).project_id;
  await f.remove(gone);
  const answer = await f.exist([kept, gone, "no-such-project", kept]);
  assert.deepEqual(answer, { [kept]: true, [gone]: false, "no-such-project": false }, "a deleted project reads as gone, a repeated id is answered once");
  assert.ok(Object.values(answer).every(value => typeof value === "boolean"));
  assert.deepEqual(await f.exist([]), {}, "asking about nothing lists nothing");
  const direct = await f.probe.client().exist(["__proto__", kept]);
  assert.deepEqual(Object.keys(direct).sort(), ["__proto__", kept].sort(), "an id named like a property is an answer, not a prototype");
  assert.equal(Object.isFrozen(direct), true);
  assert.equal(Object.getPrototypeOf(direct), Object.prototype);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const leaky = createPluginProjectsClient({ existing: async () => new Set(["asked", "other-project", "third-project"]) }, gate);
  assert.deepEqual(await leaky.exist(["asked", "absent"]), { asked: true, absent: false }, "what the Host knows beyond the ids asked never reaches the plugin");
});

test("S-96 RAC-1063 what is not a list of valid ids is refused before the Host is asked, and a Host that cannot look says so instead of saying gone", async () => {
  let asked = 0;
  const client = createPluginProjectsClient({ existing: async () => { asked += 1; return new Set(); } }, gate);
  const most = 200; // S-96 specifies an internal batch size, not a limit on the caller.
  const invalid = { code: "plugin.projects_input_invalid" };
  for (const id of ["", "a\u0000b"]) await assert.rejects(client.exist([id]), invalid, JSON.stringify(id.slice(0, 12)));
  await assert.rejects(Reflect.apply(client.exist, client, ["not-a-list"]), invalid);
  await assert.rejects(Reflect.apply(client.exist, client, [[7]]), invalid);
  assert.equal(asked, 0, "the Host was not asked");
  assert.equal(Object.keys(await client.exist(Array.from({ length: most }, (_, index) => `p${index}`))).length, most, "one complete batch");
  const batches: string[][] = [];
  const paged = createPluginProjectsClient({ existing: async ids => { batches.push([...ids]); return new Set([...ids, "unasked"]); } }, gate);
  assert.deepEqual(await paged.exist(Array(most + 1).fill("same")), { same: true });
  assert.deepEqual(batches, [["same"]]);
  const ids = Array.from({ length: 2 * most + 1 }, (_, index) => `p${index}`);
  assert.deepEqual(Object.keys(await paged.exist(ids)), ids);
  assert.deepEqual(batches.slice(1).map(items => items.length), [most, most, 1]);
  assert.deepEqual(batches.slice(1).flat(), ids);
  const prefix = "x".repeat(200);
  assert.deepEqual(await paged.exist([prefix + "a", prefix + "b"]), { [prefix + "a"]: true, [prefix + "b"]: true });
  assert.deepEqual(batches.at(-1), [prefix + "a", prefix + "b"]);
  const unreadable = createPluginProjectsClient({ existing: async () => { throw new Error("catalog not readable"); } }, gate);
  await assert.rejects(unreadable.exist(["kept"]), /catalog not readable/u);
});

/**
 * Break the Home's project catalog for the Host's own open catalog connection: hide the table `listProjects` reads. Returns the function
 * that puts it back. Use the Host's SQLite binding for both schema changes: mixing node:sqlite with its WAL-backed connection leaves
 * the restored table invisible to the open Host connection. Overwriting the file also fails because that connection stays open.
 */
function breakProjectCatalog(home: string): () => void {
  const db = openTestSqlite(join(home, "projects", "catalog.db"));
  db.exec("ALTER TABLE projects RENAME TO projects_hidden");
  db.close();
  return () => { const back = openTestSqlite(join(home, "projects", "catalog.db")); back.exec("ALTER TABLE projects_hidden RENAME TO projects"); back.close(); };
}

// RAC-2735 (T-358): a damaged catalog produces a Host diagnostic with schema details. The plugin receives only the availability error.
test("S-96 RAC-2735 a project catalog that cannot be read is answered as actions.unavailable, without a local path", async t => {
  const f = await started(t), project = await f.project("S-96 目录读失败");
  assert.deepEqual(await f.exist([project.project_id]), { [project.project_id]: true }, "the service answers while the catalog is readable");
  const restore = breakProjectCatalog(f.home);
  try {
    const logged: HostLogEntry[] = [], stopCapturing = captureHostLog(logged);
    try {
      // The plugin's own client: an action in the project cannot be reached while the catalog it opens the project from is unreadable (batch 109-3).
      await assert.rejects(f.probe.client().exist([project.project_id]), (error: unknown) => {
        assert.ok(error instanceof ActionError, "the plugin sees an ActionError, not the raw SQLite error");
        assert.equal(error.code, "actions.unavailable");
        assert.equal(error.text_key, "workbench.chooser.can-t-read-project-list-right-now");
        assert.equal(error.text_args, undefined);
        assert.equal(error.cause, undefined);
        assert.equal(error.details, undefined, "catalog diagnostics stay with the Host");
        assert.doesNotMatch(error.message + JSON.stringify(error), /catalog\.db|home-runtime-|\/(?:Users|private|var)\/|SQLITE|projects_hidden|catalog\.database_invalid/u, "no path or schema diagnostic reaches the plugin");
        return true;
      });
    } finally { stopCapturing(); }
    assert.equal(logged.length, 1, "a failed catalog read writes exactly one Host warning");
    const [warning] = logged;
    assert.equal(warning!.level, "warn");
    assert.equal(warning!.area, "plugins");
    assert.equal(warning!.event, "projects_catalog_unreadable");
    assert.deepEqual(Object.keys(warning!.error!).sort(), ["code", "name"], "the logged error has only name and code");
    assert.equal(typeof warning!.error!.name, "string");
    assert.equal(warning!.error!.code, "catalog.database_invalid");
    assert.equal(warning!.fields, undefined, "the warning has no path-bearing fields");
    assert.doesNotMatch(JSON.stringify(warning), /catalog\.db|home-runtime-|\/(?:Users|private|var)\//u, "no local path reaches the Host log");
  } finally { restore(); }
  assert.deepEqual(await f.exist([project.project_id, "no-such-project"]), { [project.project_id]: true, "no-such-project": false },
    "the same plugin action answers again after the catalog is restored");
});

// RAC-2736 (T-358): "a catalog that cannot be read says nothing" — the call rejects instead of answering any id as gone: the plugin never
// receives a boolean map (which would report ids as no longer existing), only the availability error.
test("S-96 RAC-2736 a failed catalog read reports no id as gone", async t => {
  const f = await started(t), kept = await f.project("S-96 kept");
  const restore = breakProjectCatalog(f.home);
  try {
    // The plugin's own client, as in RAC-2735: the project's action line opens the project from the catalog this test breaks.
    const outcome = await f.probe.client().exist([kept.project_id, "no-such-project"]).then(answer => ({ answer }), error => ({ error }));
    assert.deepEqual(Object.keys(outcome), ["error"], "the failed read is not answered as booleans, so no id is reported gone");
    assert.ok("error" in outcome && outcome.error instanceof ActionError && outcome.error.code === "actions.unavailable", "the one answer is the plugin-facing availability error");
  } finally { restore(); }
  assert.deepEqual(await f.exist([kept.project_id, "no-such-project"]), { [kept.project_id]: true, "no-such-project": false },
    "the same plugin action answers both ids after the catalog is restored");
});

test("S-96 RAC-1064 a grant revoked while the Host is looking, and a plugin that is stopped, get no answer", async t => {
  let held = true;
  const revoking = createPluginProjectsClient({ existing: async () => { held = false; return new Set(["kept"]); } },
    { assertActive() {}, requireGrant() { if (!held) throw new Error("grant revoked"); } });
  await assert.rejects(revoking.exist(["kept"]), /grant revoked/u, "the grant is checked again before the answer leaves");
  const f = await started(t), client = f.probe.client(), project = await f.project("S-96 stopped");
  assert.deepEqual(await client.exist([project.project_id]), { [project.project_id]: true });
  await f.platform.runtime.stop(f.install.install_id);
  const settled = (promise: Promise<unknown>) => Promise.race([promise.then(() => true, () => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 200))]);
  assert.equal(await settled(client.exist([project.project_id])), false, "a stopped plugin's call never answers");
});

// A signed package runs in the partitions it is installed in (batch 109-3; a Home scope is refused): installing it there granted what it declares.
test("S-96 RAC-1065-SIGNED a real package queries projects once installed, and a read service stays its partition's default when the grant is narrowed", sandboxTimeout, async t => {
  const served = await serveHomeRuntime(t), kept = await served.project("sandbox projects kept"), gone = await served.project("sandbox projects gone");
  const removal = await served.request(`/api/settings/projects/${gone.project_id}/delete`, { method: "POST", body: { delete_confirmed: true, idempotency_key: "sandbox-projects-delete" } });
  assert.equal(removal.status, 200, await removal.clone().text());
  const ids = [kept.project_id, gone.project_id, "no-such-project"];
  const bundle = projectsPackage(ids);
  const client = served.host.actionClient(kept.reference);
  const preview = await client.invoke(person(kept.project_id), ref(pluginInstallActions.preview), { bundle }) as { preview_id: string; runtime_scope: string };
  assert.equal(preview.runtime_scope, "project");
  await client.invoke(person(kept.project_id), ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const installed = await client.invoke(person(kept.project_id), ref(pluginInstallActions.installed), {}) as { plugins: Array<{ install_id: string; plugin_id: string }> };
  const install = installed.plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID); assert.ok(install);
  // The caller does not hold projects:exist: that comes from the installation's grant.
  const caller = { ...person(kept.project_id), permissions: ["storage:private"] };
  const views = await operationsOf(client, caller);
  const query = (input = {}) => operate(client, caller, views, "notes.list", input);
  // Install means grant: the one consent above granted projects:exist with the rest of the Manifest.
  const answer = await query() as Array<{ id: string; text: string }>;
  assert.deepEqual(answer.map(row => row.id), ["answer"]);
  assert.deepEqual(JSON.parse(answer[0]!.text), { [kept.project_id]: true, [gone.project_id]: false, "no-such-project": false });
  const firstBatch = Array.from({ length: 200 }, (_, index) => "id-" + index);
  const continued = await query({ ids: [...firstBatch, kept.project_id] }) as Array<{ id: string; text: string }>;
  assert.deepEqual(continued.map(row => row.id), ["answer"]);
  assert.deepEqual(JSON.parse(continued[0]!.text), {
    ...Object.fromEntries(firstBatch.map(id => [id, false])), [kept.project_id]: true,
  });
  assert.deepEqual(await query({ ids: [...firstBatch, ""] }), [{ id: "denied", text: "plugin.projects_input_invalid" }]);
});

// The Home-scope variant is gone with the Home package runtime (batch 109-3): a signed package's installation is a partition's.
test("S-96 RAC-1065-RESTORE-project a disabled signed package keeps its install grants, stays disabled after a Host restart, and answers once enabled", sandboxTimeout, async t => {
  const home = await openTestHome(t), project = await home.createProject("projects grant restart");
  const caller = person(project.project_id), client = home.host.actionClient(project.reference);
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle: projectsPackage([project.project_id, "unknown"]) }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const control = (host: MolisWorkLocalHost, action: "disable" | "enable", expected_installation?: SurfaceInstallationRef) =>
    host.actionClient(project.reference).invoke(caller, ref(pluginControlActions[action]), { plugin_id: PACKAGE_PLUGIN_ID, ...(expected_installation ? { expected_installation } : {}) });
  const list = async (host: MolisWorkLocalHost) => {
    const result = await host.actionClient(project.reference).invoke(caller, ref(pluginInstallActions.installed), {}) as
      { plugins: Array<{ install_id: string; plugin_id: string; state: string; permissions: Array<{ permission: string }> }> };
    return result.plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID)!;
  };
  await control(home.host, "disable");
  const before = await list(home.host); assert.equal(before.state, "disabled");
  await home.close(); await home.host.close();
  const restarted = new MolisWorkLocalHost({ homeDirectory: home.home, completeText: null });
  const served = await serveTestHost(null, { home: home.home, host: restarted });
  try {
    assert.equal((await list(restarted)).state, "disabled");
    const after = await list(restarted);
    assert.equal(after.install_id, before.install_id);
    assert.ok(after.permissions.some(item => item.permission === PLUGIN_PROJECTS_EXIST_PERMISSION));
    const projectEnable = (await restarted.actionClient(project.reference).invoke(caller, ref(pluginInstallActions.installed), {}) as
      { plugins: Array<{ plugin_id: string } & Omit<SurfaceInstallationRef, "scope">> }).plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID);
    await control(restarted, "enable", projectEnable && projectInstallation(projectEnable));
    // The person calls with the action's declared permission (`storage:private`); projects:exist stays the installation's grant.
    const target = restarted.actionClient(project.reference), who = { ...caller, permissions: [...caller.permissions, "storage:private"] };

    const answer = await operate(target, who, await operationsOf(target, who), "notes.list", {}) as Array<{ id: string; text: string }>;
    assert.deepEqual(answer.map(row => row.id), ["answer"]);
    assert.deepEqual(JSON.parse(answer[0]!.text), { [project.project_id]: true, unknown: false }, "the current grant reaches the plugin's code through its actual owner");
  } finally { await served.close(); await restarted.close(); }
});

test("S-96 RAC-1067 a project instance is given the service by the same rule, answered from the port the platform was given", async t => {
  const directory = mkdtempSync(join(tmpdir(), "plugin-projects-")), file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), platforms: ReturnType<typeof createPluginPlatform>[] = [];
  t.after(async () => {
    for (const platform of platforms) { await platform.closeCoordination(); for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id); }
    store.close(); rmSync(directory, { recursive: true, force: true });
  });
  // The declaring plugin's platform answers its services from a permission service, where the person turns projects:exist off (perm-11b).
  const permissions = testPermissionService();
  const start = async (name: string, declare: boolean) => {
    const ports = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (id: string) => store.eventCursor(id) };
    const platform = createPluginPlatform({ db: store.db, project_id: DEMO_PROJECT_ID, actor_id: "tester", actions: pluginActions(store, DEMO_PROJECT_ID), home: null,
      projects: { existing: async ids => new Set(ids.filter(id => id === "kept")) },
      artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
      ...(declare ? { servicePermits: servicePermission(() => permissions, DEMO_PROJECT_ID) } : {}) });
    platforms.push(platform);
    let context: PluginStartContext | undefined;
    const definition: PluginDefinition = { manifest: { ...manifestWithout(declare), plugin_uuid: testPluginUuid(`com.example.${name}`), name, publisher: { publisher_id: "example" } },
      async start(value) { context = value; return { actions: [] }; } };
    const report = await platform.start([preinstalledEntry(platform, definition)]);
    assert.deepEqual(report.failed, []);
    return { platform, services: () => context!.services!, install: () => platform.runtime.list().find(record => record.plugin_id === definition.manifest.plugin_uuid)! };
  };
  // Batch 113 P3 (统筹 12-05 裁定 5): the service is given to every enabled plugin (was: none to one that did not declare it); the undeclared
  // plugin's platform has no permission service, so the call is answered from the installation's grants, which hold no `projects:exist` here.
  const undeclared = (await start("projectshalfnone", false)).services().projects!;
  assert.deepEqual(Object.keys(undeclared), ["exist"]);
  await assert.rejects(undeclared.exist(["kept"]), { code: "plugin.grant_denied" });
  const declared = await start("projectshalf", true);
  assert.deepEqual(await declared.services().projects!.exist(["kept", "gone"]), { kept: true, gone: false });
  await declared.platform.runtime.stop(declared.install().install_id);
  await setServiceSwitch(permissions, testPluginUuid("com.example.projectshalf"), DEMO_PROJECT_ID, PLUGIN_PROJECTS_EXIST_PERMISSION, false);
  await declared.platform.runtime.start(declared.install().install_id);
  await assert.rejects(declared.services().projects!.exist(["kept"]), { code: "plugin.grant_denied" }, "the person turned it off");
});

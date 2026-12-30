import assert from "node:assert/strict";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalMcpServer } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, PLUGIN_INSTALL_PERMISSIONS, PluginHostExecutor, PluginInstallService, PluginPackageStore, existingPartitionPluginHost, pluginControlActions, pluginInstallActions, pluginInstallProvider, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import { PACKAGE_ACTIONS, PACKAGE_CODE, PACKAGE_PLUGIN_ID, packageAuthor, codeBundle, type PackageFiles } from "./fixtures/code-package.js";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { caller, installedPackageHost, sandboxTimeout, observePackageLifecycle, projectInstallation } from "./fixtures/installed-package-host.js";

// BL-623 (ac-trust, S-84): what the person does with a plugin installed from a signed package once it is installed. A newer package of the same
// plugin and publisher is its upgrade (the install path, preview then confirm); switching it off and on and taking it off are three actions of
// the person's own, `plugins.installed.{disable,enable,uninstall}@1`. BL623-01 an upgrade keeps the installation and its data and runs the new
// code; BL623-02 what is not an upgrade is refused and changes nothing; BL623-03 switching off keeps the data and stays off across a restart,
// switching on runs it again; BL623-04 taking it off keeps or deletes the data as the person says; BL623-06 only the person, in a project, reaches the three actions; BL623-07 a plugin that did not
// belong to an installed package is not touched by them. The release's own packages have the same controls.

/** The other code of the same plugin: what it adds it keeps as `v2:` and the text. */
const V2 = PACKAGE_CODE.replace("text: input.text,", "text: 'v2:' + input.text,");
/** The package of the same UUID that runs other code. */
const upgrade = () => (files: PackageFiles, manifest: PluginManifest) => {
  manifest.name = "Code package v2";
  files[PLUGIN_PACKAGE_FILES.entry] = V2;
};
/**
 * The newer package that also asks to send requests through the person's bound accounts (`connections:use`): a service used only on the
 * person's stored allow in the permission service (batch 113 P3; read and local-write services follow the space's default, so an extra one of
 * those would prove nothing).
 */
const ACCOUNT_USE = "connections:use";
const upgradeAskingForAccountUse = (files: PackageFiles, manifest: PluginManifest) => {
  upgrade()(files, manifest);
  manifest.permissions = [...manifest.permissions, { permission: ACCOUNT_USE, reason: "Send through your account" }];
  // Declaring account use names the accounts it uses, as any package that asks for it does.
  manifest.connections = { slots: [{ slot_id: "account", service_id: "figma", reason: "Send through your account" }] };
};
/** Whether the permission service holds the person's lasting allow of `permission` for the package's plugin in the demo project. */
async function storedAllow(h: Host, permission: string): Promise<boolean> {
  const service = h.host.permissions?.service;
  assert.ok(service, "the Host's permission service");
  const item = capability.service(permission);
  const rows = await service.listGrants(caller, { scopeKey: permissionScopeKey({ kind: "partition", partitionId: DEMO_PROJECT_ID }), subjectKey: pluginSubjectKey(PACKAGE_PLUGIN_ID), capabilityPrefix: item }, { page_size: 10 });
  return rows.items.some(row => row.capability === item && row.effect === "allow");
}
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

type Host = Awaited<ReturnType<typeof installedPackageHost>>;
async function notes(h: Host) {
  const list = (await h.operation("notes.list"))!;
  return (await h.client.invoke(caller, list, {}) as Array<{ text: string }>).map(note => note.text);
}
async function add(h: Host, text: string) { return h.client.invoke(caller, (await h.operation("notes.add"))!, { text }); }
const only = async (h: Host) => { const [one] = await h.plugins(); return one!; };

test("BL623-01 S-84 a newer package of an installed plugin and publisher is its upgrade: the installation and its data stay and the new code runs", sandboxTimeout, async () => {
  const h = await installedPackageHost(), publisher = packageAuthor();
  try {
    await h.install(codeBundle(publisher));
    const before = await only(h);
    await add(h, "one");
    await h.install(codeBundle(publisher, upgrade()));
    const after = await only(h);
    assert.deepEqual([after.state, after.install_id], ["running", before.install_id], "the same installation, now on the new package, running");
    assert.notEqual(after.manifest_digest, before.manifest_digest);
    assert.deepEqual(await notes(h), ["one"], "what it kept is still there");
    await add(h, "two");
    assert.deepEqual(await notes(h), ["one", "v2:two"], "the new code runs");
    await h.reopen();
    assert.deepEqual([(await only(h)).manifest_digest, (await only(h)).state], [after.manifest_digest, "running"], "and a restart starts the new package");
    assert.deepEqual(await notes(h), ["one", "v2:two"]);
  } finally { await h.close(); }
});

test("BL623-01 S-84 a newer package that asks for more than the installed one gets it from the person's confirmation of the preview, and not before", sandboxTimeout, async () => {
  const h = await installedPackageHost(), publisher = packageAuthor();
  try {
    await h.install(codeBundle(publisher));
    assert.equal(await storedAllow(h, ACCOUNT_USE), false, "the installed version does not ask to use the person's accounts, so nothing allows it");
    await h.install(codeBundle(publisher, upgradeAskingForAccountUse));
    assert.equal(await storedAllow(h, ACCOUNT_USE), true, "the person's confirmation of the newer package is their lasting allow of what it adds");
    await add(h, "two");
    assert.deepEqual(await notes(h), ["v2:two"], "the new version runs");
  } finally { await h.close(); }
});

// X-2a ⑤: a package's own effect list and the approval kept beside it are gone; what guards a newer package's extra permission is the
// install confirm chain alone (the person's consent, the preview the Host holds for them, the person's own entry). Until that chain is walked
// the permission service holds no allow of what the newer package adds, and the management "upgrade" only replays what is registered.
// The extra permission is one used only on a stored allow (`connections:use`, batch 113 P3): user 12-05 chose to test the refusal that remains.
test("S-84 X-2a a newer package asking for one more permission adds nothing while it is refused at the confirmation without consent, held only as a preview, or confirmed from an entry that is not the person's own, nor through the management upgrade, which replays only the registered definition; the person's confirmation adds it", sandboxTimeout, async () => {
  const h = await installedPackageHost(), publisher = packageAuthor();
  try {
    await h.install(codeBundle(publisher));
    await add(h, "one");
    const installed = await only(h), before = await h.data(installed.install_id);
    const unchanged = async (what: string) => {
      assert.equal(await storedAllow(h, ACCOUNT_USE), false, `${what}: the permission service holds no allow of the extra permission`);
      assert.deepEqual(await h.data(installed.install_id), before, `${what}: no record is written`);
      const now = await only(h);
      assert.deepEqual([now.manifest_digest, now.state, now.install_id], [installed.manifest_digest, "running", installed.install_id], `${what}: the installation is the one installed`);
    };
    const preview = async () => (await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: codeBundle(publisher, upgradeAskingForAccountUse) }) as { preview_id: string }).preview_id;
    const confirm = { capability_id: pluginInstallActions.confirm.capability_id };
    // (a) the person's confirmation without consent
    const declined = await preview();
    await assert.rejects(h.client.invoke(h.person, confirm, { preview_id: declined, consent: false }), refused("plugin.consent_required"));
    await unchanged("(a) consent: false");
    // (b) a preview the person never confirms
    const held = await preview();
    await unchanged("(b) previewed, not confirmed");
    // (c) confirming the held preview from an entry that is not the person's own
    const { user_action: _entry, ...withoutEntry } = h.person;
    await assert.rejects(h.client.invoke(withoutEntry, confirm, { preview_id: held, consent: true }), refused("actions.forbidden"), "(c) a user call without the protected entry's user_action");
    // Confirming is the person's own: an agent, MCP or workflow call is forbidden, and a plugin call without a plugin caller is not a caller.
    for (const [audience, code] of [["agent", "actions.forbidden"], ["mcp", "actions.forbidden"], ["workflow", "actions.forbidden"], ["plugin", "host.plugin_caller_invalid"]] as const)
      await assert.rejects(h.client.invoke({ ...h.person, audience }, confirm, { preview_id: held, consent: true }), refused(code), `(c) ${audience}`);
    await unchanged("(c) confirmed from another entry");
    // The management "upgrade" (POST /api/plugins/<id>/upgrade calls the platform's upgrade with no definition) replays the registered
    // definition: the held package does not come in through it.
    const platform = await h.host.withProject(h.reference, runtime => runningPluginPlatform(runtime.store, DEMO_PROJECT_ID, PACKAGE_PLUGIN_ID));
    assert.ok(platform);
    await platform.upgrade(PACKAGE_PLUGIN_ID);
    await unchanged("management upgrade");
    // The person's own confirmation of the held preview, with consent, is what adds it.
    await h.client.invoke(h.person, confirm, { preview_id: held, consent: true });
    assert.equal(await storedAllow(h, ACCOUNT_USE), true, "the person's confirmation stores the allow");
    await add(h, "two");
    assert.deepEqual(await notes(h), ["one", "v2:two"]);
    assert.notEqual((await only(h)).manifest_digest, installed.manifest_digest);
  } finally { await h.close(); }
});

test("BL623-02 S-84 the same UUID retains its data across an identical install and a confirmed author change", sandboxTimeout, async () => {
  const h = await installedPackageHost();
  try {
    const first = codeBundle(packageAuthor("First author"));
    await h.install(first);
    await add(h, "one");
    const before = await only(h);
    await h.install(first);
    assert.deepEqual(await only(h), before);
    await h.install(codeBundle(packageAuthor("Second author"), upgrade()));
    assert.equal((await only(h)).install_id, before.install_id);
    assert.notEqual((await only(h)).manifest_digest, before.manifest_digest);
    assert.deepEqual(await notes(h), ["one"]);
  } finally { await h.close(); }
});

for (const persistentCrash of [false, true]) {
  test(`G3 S-84 an installed plugin retries once per project open and ${persistentCrash ? "stays quarantined after repeated failures" : "recovers from a transient startup failure"}`, async t => {
    const h = await openTestHome(t);
    const project = await createPackageProject(h, "Startup recovery");
    const projectId = project.project_id;
    // Control the fixture's entrypoint outcome. Installation, action registration, recovery and quarantine use the production host.
    let starts = 0, writes = 0;
    const start = PluginHostExecutor.prototype.start;
    t.mock.method(PluginHostExecutor.prototype, "start", function (this: PluginHostExecutor, ...args: Parameters<typeof start>) {
      const [definition, context] = args;
      if (definition.manifest.plugin_uuid !== PACKAGE_PLUGIN_ID) return start.apply(this, args);
      return start.call(this, { ...definition, async start() {
        starts++;
        if (starts === 2 || persistentCrash && starts > 2) throw new Error("fixture startup failure");
        return { views: [], actions: [
          { capability_id: PACKAGE_ACTIONS.add, handle: () => { writes++; return true; } },
          { capability_id: PACKAGE_ACTIONS.list, handle: () => [] },
        ] };
      } }, context);
    });
    await project.install(codeBundle(packageAuthor()));
    const ref = h.host.projects().find(row => row.project_id === projectId)!;
    const who = { ...caller, project_id: projectId }, client = h.host.actionClient(ref);
    await client.invoke(who, { capability_id: PACKAGE_ACTIONS.add }, { text: "kept" });
    await h.host.closeProject(ref);
    if (persistentCrash) {
      // A cold link can prepare its plugin directory before the same request renders the project page.
      const withProject = h.host.withProject.bind(h.host);
      t.mock.method(h.host, "withProject", (reference: typeof ref, operation: Parameters<typeof withProject>[1]) =>
        withProject(reference, operation, { activatePlugins: true }), { times: 1 });
    }
    const open = async () => {
      const response = await fetch(h.origin + "/projects/" + projectId + "/");
      assert.equal(response.status, 200);
      await response.text();
    };
    const state = () => {
      const platform = existingPartitionPluginHost(h.home)?.platform(PACKAGE_PLUGIN_ID, projectId);
      assert.ok(platform);
      const { state, recovery_count } = platform.runtime.get(PACKAGE_PLUGIN_ID);
      return [state, recovery_count];
    };
    await open();
    assert.deepEqual(state(), ["crashed", 0], "the opening that failed does not retry itself");
    await h.host.inspectActions(who, ref);
    assert.deepEqual(state(), ["crashed", 0], "action discovery consumes no recovery attempt");
    await open();
    if (persistentCrash) {
      assert.deepEqual(state(), ["crashed", 1]);
      await open();
      assert.deepEqual(state(), ["crashed", 2]);
      await open();
      assert.deepEqual(state(), ["quarantined", 3]);
      await open();
      assert.deepEqual(state(), ["quarantined", 3]);
      assert.equal(starts, 5, "the quarantined plugin never entered startup again");
    } else {
      assert.equal(state()[0], "running");
      assert.equal(starts, 3, "the next opening started the plugin once");
      assert.deepEqual(await client.invoke(who, { capability_id: PACKAGE_ACTIONS.list }, {}), []);
      const installed = (await project.overview()).find(row => row.plugin_id === PACKAGE_PLUGIN_ID);
      assert.equal(installed?.state, "running");
      assert.equal(installed.recovery_error, null);
      const listed = await client.discoverOne(who, { capability_id: PACKAGE_ACTIONS.add });
      assert.ok(listed?.availability.available);
      const saved = { capability_id: listed.capability_id, provider_id: listed.provider.provider_id };
      await h.grant("runtime:notes", projectId, [listed]);
      const read = { capability_id: PACKAGE_ACTIONS.list, provider_id: saved.provider_id };
      await h.revoke("runtime:notes", projectId, [read]);
      const mcp = new LocalMcpServer(withMolisWorkProjectCatalog, "runtime", { projectId, databasePath: ref.storage_key, webBaseUrl: h.origin },
        { homeDirectory: h.home, webBaseUrl: h.origin, runtimeContext: { runtime_id: "notes", host_declares_stable: true, stable_work_context_id: "notes" } }, h.host, h.origin);
      t.after(() => mcp.close());
      const tool = molisWorkActionToolName(saved);
      const toolListed = async () => {
        const response = await mcp.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
        return (response?.result as { tools: { name: string }[] }).tools.some(row => row.name === tool);
      };
      assert.equal(await toolListed(), true);
      await project.disable(PACKAGE_PLUGIN_ID);
      assert.equal((await client.discover(who)).some(row => row.provider.plugin_id === PACKAGE_PLUGIN_ID), false);
      assert.equal(await client.discoverOne(who, saved), undefined);
      assert.equal(h.host.inspectOneActionMetadata(who, saved, ref), undefined);
      await assert.rejects(client.invoke(who, saved, { text: "blocked" }), refused("actions.plugin_disabled"));
      await assert.rejects(mcp.callTool(tool, { text: "cached" }), refused("actions.plugin_disabled"));
      assert.equal(await toolListed(), false);
      await assert.rejects(mcp.callTool(tool, { text: "unlisted" }), refused("actions.plugin_disabled"));
      await assert.rejects(mcp.callTool(molisWorkActionToolName(read), {}), refused("mcp.tool_unknown"));
      assert.equal(writes, 1, "the disabled call did not reach the handler");
      const other = await h.createProject("Without the notes plugin");
      await assert.rejects(h.host.actionClient(other.reference).invoke({ ...who, project_id: other.project_id },
        { capability_id: PACKAGE_ACTIONS.add }, { text: "absent" }), refused("actions.missing"));
      await h.host.closeProject(ref);
      await open();
      await assert.rejects(client.invoke(who, { capability_id: PACKAGE_ACTIONS.list }, {}), refused("actions.plugin_disabled"));
      assert.equal(starts, 3, "a disabled installation stays off when the project reopens");
      const row = (await project.overview()).find(item => item.plugin_id === PACKAGE_PLUGIN_ID)!;
      await h.web.post(`/projects/${projectId}/api/plugin-trust/installed/enable`, {
        plugin_id: PACKAGE_PLUGIN_ID, expected_installation: projectInstallation(row),
      });
      assert.equal(await toolListed(), true);
      assert.ok((await client.discoverOne(who, saved))?.availability.available);
      assert.equal(await client.invoke(who, saved, { text: "enabled" }), true);
      assert.equal(writes, 2);
      await project.disable(PACKAGE_PLUGIN_ID);
      await project.uninstall(PACKAGE_PLUGIN_ID);
      await open();
      assert.equal(existingPartitionPluginHost(h.home)?.platform(PACKAGE_PLUGIN_ID, projectId), undefined);
      assert.equal(starts, 4, "uninstall prevented another start");
      await assert.rejects(client.invoke(who, { capability_id: PACKAGE_ACTIONS.list }, {}), refused("actions.missing"));
    }
  });
}

// The person's switch-off is the partition's, kept with its member row in the project catalog (batch 109-3, user decision 2026-11-28), so the
// restart cases run in a project the catalog holds, as every project of a real Home is.
test("BL623-03 S-84 a signed plugin switched off keeps its data and stays off across a restart; switched on it runs again", sandboxTimeout, async () => {
  const h = await installedPackageHost({ catalog: true }), publisher = packageAuthor();
  try {
    await h.install(codeBundle(publisher));
    await add(h, "one");
    assert.deepEqual(await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID }), { plugin_id: PACKAGE_PLUGIN_ID, state: "disabled" });
    assert.equal((await only(h)).state, "disabled");
    assert.equal(await h.operation("notes.add"), undefined, "its actions are no longer offered");
    await assert.rejects(h.client.invoke(caller, { capability_id: PACKAGE_ACTIONS.add }, { text: "blocked" }), refused("actions.plugin_disabled"));
    await h.reopen();
    assert.equal((await only(h)).state, "disabled", "a restart does not start it");
    assert.equal(await h.operation("notes.add"), undefined);
    await assert.rejects(h.client.invoke(caller, { capability_id: PACKAGE_ACTIONS.add }, { text: "blocked" }), refused("actions.plugin_disabled"));
    assert.deepEqual(await h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID }), { plugin_id: PACKAGE_PLUGIN_ID, state: "running" });
    assert.ok(await h.operation("notes.add"), "its actions are offered again");
    await add(h, "two");
    assert.deepEqual(await notes(h), ["one", "two"], "its data was kept, and it works");
  } finally { await h.close(); }
});

async function upgradeWhileOff(restart: boolean) {
  const h = await installedPackageHost({ catalog: true }), publisher = packageAuthor();
  try {
    const previousList = { capability_id: "fixture.notes.previous_list" };
    await h.install(codeBundle(publisher, (files, manifest) => {
      files[PLUGIN_PACKAGE_FILES.entry] = PACKAGE_CODE.replace(PACKAGE_ACTIONS.list, previousList.capability_id);
      return { ...manifest, actions: manifest.actions!.map(action =>
        action.capability_id === PACKAGE_ACTIONS.list ? { ...action, ...previousList } : action) };
    }));
    await add(h, "one");
    await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
    if (restart) await h.reopen();
    await assert.rejects(h.client.invoke(caller, previousList, {}), refused("actions.plugin_disabled"));
    await h.install(codeBundle(publisher, upgrade()));
    const after = await only(h);
    assert.equal(after.state, "disabled", "a new package never switches it on");
    assert.equal((await h.client.discover(caller)).some(view => view.provider.plugin_id === PACKAGE_PLUGIN_ID), false);
    await assert.rejects(h.client.invoke(caller, { capability_id: PACKAGE_ACTIONS.add }, { text: "blocked" }), refused("actions.plugin_disabled"));
    await assert.rejects(h.client.invoke(caller, { capability_id: PACKAGE_ACTIONS.list }, {}), refused("actions.plugin_disabled"));
    await assert.rejects(h.client.invoke(caller, previousList, {}), refused("actions.missing"));
    if (restart) {
      await h.reopen();
      await assert.rejects(h.client.invoke(caller, { capability_id: PACKAGE_ACTIONS.list }, {}), refused("actions.plugin_disabled"));
    }
    await h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID });
    await add(h, "two");
    assert.deepEqual(await notes(h), ["one", "v2:two"], "switched on, it is the new version, with the data it had");
  } finally { await h.close(); }
}

test("BL623-03 S-84 a signed plugin that is switched off can still be upgraded in the same run, and stays off", sandboxTimeout, () => upgradeWhileOff(false));
test("BL623-03 S-84 a signed plugin that is switched off can still be upgraded after a restart, and stays off", sandboxTimeout, () => upgradeWhileOff(true));

test("BL623-04 S-84 taking a signed plugin off keeps its data when the person says so, and deletes it when they do not", sandboxTimeout, async () => {
  const h = await installedPackageHost(), publisher = packageAuthor();
  try {
    await h.install(codeBundle(publisher));
    const { install_id } = await only(h);
    await add(h, "one");
    assert.deepEqual(await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true }), { plugin_id: PACKAGE_PLUGIN_ID, state: "uninstalled" });
    assert.deepEqual(await h.plugins(), [], "it is no longer installed");
    assert.equal(await h.operation("notes.add"), undefined, "its actions are gone");
    assert.notDeepEqual(await h.data(install_id), [], "its data was kept");
    await h.install(codeBundle(publisher));
    assert.deepEqual(await notes(h), ["one"], "installed again, it finds what it kept");
    const again = (await only(h)).install_id;
    await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: false });
    assert.deepEqual(await h.plugins(), []);
    assert.deepEqual(await h.data(again), [], "its data was deleted");
  } finally { await h.close(); }
});

test("BL623-06 S-84 only the person in a project reaches the three actions: an Agent, MCP, a workflow, a plugin, a call without the entry's credential and one without a project are refused, and nothing is reached", async () => {
  let reached = 0;
  const controlled: unknown[] = [];
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore("/nonexistent"), installInProject: async () => undefined, installed: async () => [],
    control: async (...args: unknown[]) => { reached += 1; controlled.push(args); return { state: "disabled" }; } });
  const actions = new ActionService();
  actions.registerProvider(pluginInstallProvider(service));
  const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "project-one", permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
  const user_action = { source: "management" as const, conversation_ref: "test:lifecycle", message_ref: "test:request" };
  const inputs = { disable: { plugin_id: PACKAGE_PLUGIN_ID }, enable: { plugin_id: PACKAGE_PLUGIN_ID, expected_installation: projectInstallation({ install_id: "x", installation_generation: "g", manifest_digest: "digest" }) }, uninstall: { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true, target: { install_id: "x", installation_generation: "g", manifest_digest: "d" } } } as const;
  for (const name of ["disable", "enable", "uninstall"] as const) {
    const action: ActionReference = { capability_id: pluginControlActions[name].capability_id };
    for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
      assert.deepEqual((await actions.discover(person({ audience }))).filter(view => view.capability_id === action.capability_id), [], `${name}: ${audience} does not see it`);
      await assert.rejects(actions.invoke(person({ audience, user_action }), action, inputs[name]), refused("actions.forbidden"), `${name}: ${audience} cannot call it`);
    }
    await assert.rejects(actions.invoke(person(), action, inputs[name]), refused("actions.forbidden"), `${name}: the person's call without the entry's credential`);
    await assert.rejects(actions.invoke(person({ user_action, project_id: null }), action, inputs[name]), refused("actions.project_required"), `${name}: without a project`);
  }
  assert.equal(reached, 0, "no refusal got as far as the project");
  await actions.invoke(person({ user_action }), { capability_id: pluginControlActions.disable.capability_id }, inputs.disable);
  assert.equal(reached, 1, "the person with the entry's credential, in a project, does");
  // W1-b: a field the action does not define is dropped before the handler, so it is the person's plain call and reaches nothing more.
  await actions.invoke(person({ user_action }), { capability_id: pluginControlActions.disable.capability_id }, { ...inputs.disable, extra: "dropped-field" });
  assert.equal(reached, 2);
  assert.doesNotMatch(JSON.stringify(controlled), /dropped-field/u);
});

test("BL623-07 S-84 controls accept an installed release package and refuse platform surfaces and absent plugins", sandboxTimeout, async () => {
  const h = await installedPackageHost({ catalog: true });
  try {
    for (const [plugin_id, code] of [[SHELF_PLUGIN_ID, "actions.input_invalid"], ["de325989-5045-4369-9147-cd49f22a6534", "plugin.state_invalid"]] as const) {
      await assert.rejects(h.control("disable", { plugin_id }), refused(code), plugin_id);
      await assert.rejects(h.control("uninstall", { plugin_id, keep_data: false }), refused(code), plugin_id);
    }
    const plugin_id = GOALS_PLUGIN_ID;
    const reader = { ...caller, permissions: [...goalsActions.snapshot.action.permissions] };
    const offered = () => h.client.discoverOne(reader, goalsActions.snapshot);
    assert.ok(await offered());
    assert.deepEqual(await h.control("disable", { plugin_id }), { plugin_id, state: "disabled" });
    await h.reopen();
    assert.equal(await offered(), undefined);
    await assert.rejects(h.client.invoke(reader, goalsActions.snapshot, {}), refused("actions.plugin_disabled"));
    assert.deepEqual(await h.control("enable", { plugin_id }), { plugin_id, state: "running" });
    assert.ok(await offered());
    assert.deepEqual(await h.control("uninstall", { plugin_id, keep_data: true }), { plugin_id, state: "uninstalled" });
    await h.reopen();
    assert.equal(await offered(), undefined);
    await assert.rejects(h.client.invoke(reader, goalsActions.snapshot, {}), refused("actions.missing"));
  } finally { await h.close(); }
});
/** The approved code starts with empty storage and fails on later starts once the person has saved a note. */
const failsWithSavedNotes = (files: PackageFiles) => {
  files[PLUGIN_PACKAGE_FILES.entry] = PACKAGE_CODE.replace("const read =", 'if (storage.get("notes")) throw new Error("saved notes");\n    const read =');
};
/**
 * One failed start leaves the installation crashed. Its own Runtime's failed recoveries consume the recovery budget and quarantine it.
 * The settings switch cannot recover a crashed installation.
 */
async function quarantine(h: Host, bundle: PluginPackageBundle, observed: ReturnType<typeof observePackageLifecycle>) {
  await h.install(bundle);
  await add(h, "one");
  assert.deepEqual(await notes(h), ["one"], "the installation holds business data");
  await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
  await assert.rejects(h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID }), { code: "plugin.executor_failed", text_key: "workbench.installed.error.enable-failed" });
  const crashed = await only(h), { runtime } = observed();
  assert.equal(crashed.state, "crashed");
  await assert.rejects(h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID }), refused("plugin.state_invalid"));
  for (const code of ["plugin.executor_failed", "plugin.executor_failed", "plugin.quarantined"])
    await assert.rejects(runtime.recover(crashed.install_id), refused(code));
  assert.equal((await only(h)).state, "quarantined");
}

test("RAC-2298 S-84 installing identical bytes preserves quarantine, data and consents", sandboxTimeout, async t => {
  const h = await installedPackageHost(), bundle = codeBundle(packageAuthor(), failsWithSavedNotes), observed = observePackageLifecycle(t);
  try {
    await quarantine(h, bundle, observed);
    const installed = await only(h), consents = h.ledger.consents(PACKAGE_PLUGIN_ID), data = await h.data(installed.install_id);
    const directories = (await readdir(join(h.home, "plugin-packages"))).sort();
    assert.notDeepEqual(data, [], "the quarantined installation still holds its business data");
    await h.install(bundle);
    assert.deepEqual(await only(h), installed, "the installation is as it was, still quarantined");
    assert.deepEqual(h.ledger.consents(PACKAGE_PLUGIN_ID), consents, "and its recorded consents");
    assert.deepEqual((await readdir(join(h.home, "plugin-packages"))).sort(), directories, "and the kept package");
    assert.deepEqual(await h.data(installed.install_id), data, "and its private data");
  } finally { await h.close(); }
});

test("RAC-2298 S-84 a missing retained package is reported without changing the installation or its data", sandboxTimeout, async () => {
  const h = await installedPackageHost(), publisher = packageAuthor();
  try {
    await h.install(codeBundle(publisher));
    await add(h, "one");
    assert.deepEqual(await notes(h), ["one"], "the installation holds business data");
    const consents = h.ledger.consents(PACKAGE_PLUGIN_ID), data = await h.data((await only(h)).install_id);
    assert.notDeepEqual(data, [], "the installation's private data is not empty");
    const root = join(h.home, "plugin-packages"), [directory] = await readdir(root), kept = join(root, directory!);
    for (const dir of await readdir(kept)) await rm(join(kept, dir), { recursive: true });
    // The listing reads the kept package (#1642), so the installation as it was is the one seen once that package is gone.
    const installed = await only(h);
    await assert.rejects(h.install(codeBundle(publisher)), refused("plugin.package_missing"), "preview reports the missing retained bytes");
    assert.deepEqual(await only(h), installed, "the installation is as it was");
    assert.deepEqual(h.ledger.consents(PACKAGE_PLUGIN_ID), consents, "and its recorded consents");
    assert.deepEqual((await readdir(root)).sort(), [directory], "and the packages kept for it");
    assert.deepEqual(await readdir(kept), [], "with nothing written back");
    assert.deepEqual(await h.data(installed.install_id), data, "and its private data");
  } finally { await h.close(); }
});

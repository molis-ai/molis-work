import assert from "node:assert/strict";
import { chmod, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { DEMO_PROJECT_ID, PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore, pluginControlActions, pluginInstallActions, pluginInstallProvider, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { PACKAGE_CODE, PACKAGE_PLUGIN_ID, newPublisher, signedPackage, type PackageFiles } from "./fixtures/code-package.js";
import { caller, installedPackageHost, mac, observeSignedPackageLifecycle, projectInstallation } from "./fixtures/signed-package-host.js";

// BL-623 (ac-trust, S-84): what the person does with a plugin installed from a signed package once it is installed. A newer package of the same
// plugin and publisher is its upgrade (the install path, preview then confirm); switching it off and on and taking it off are three actions of
// the person's own, `plugins.installed.{disable,enable,uninstall}@1`. BL623-01 an upgrade keeps the installation and its data and runs the new
// code; BL623-02 what is not an upgrade is refused and changes nothing; BL623-03 switching off keeps the data and stays off across a restart,
// switching on runs it again; BL623-04 taking it off keeps or deletes the data as the person says; BL623-06 only the person, in a project, reaches the three actions; BL623-07 a plugin that did not
// come from a signed package is not touched by them.

/** The other code of version 1.1.0: what it adds it keeps as `v2:` and the text. */
const V2 = PACKAGE_CODE.replace("text: input.text,", "text: 'v2:' + input.text,");
/** The package of version 1.1.0 that declares it can be upgraded to from 1.0.0, and runs other code. */
const upgrade = (declare = true) => (files: PackageFiles, manifest: PluginManifest) => {
  files[PLUGIN_PACKAGE_FILES.entry] = V2;
  if (declare) manifest.upgrade_compatibility = { compatible_from_versions: ["1.0.0"] };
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
  const rows = await service.listGrants({ scopeKey: permissionScopeKey({ kind: "partition", partitionId: DEMO_PROJECT_ID }), subjectKey: pluginSubjectKey(PACKAGE_PLUGIN_ID), capabilityPrefix: item }, { page_size: 10 });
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

test("BL623-01 S-84 a newer package of an installed plugin and publisher is its upgrade: the installation and its data stay and the new code runs", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    const before = await only(h);
    assert.equal(before.version, "1.0.0");
    await add(h, "one");
    await h.install(signedPackage(publisher, upgrade(), { version: "1.1.0" }));
    const after = await only(h);
    assert.deepEqual([after.version, after.state, after.install_id], ["1.1.0", "running", before.install_id], "the same installation, now at the new version, running");
    assert.deepEqual(await notes(h), ["one"], "what it kept is still there");
    await add(h, "two");
    assert.deepEqual(await notes(h), ["one", "v2:two"], "the new code runs");
    await h.reopen();
    assert.deepEqual([(await only(h)).version, (await only(h)).state], ["1.1.0", "running"], "and a restart starts the new version");
    assert.deepEqual(await notes(h), ["one", "v2:two"]);
  } finally { await h.close(); }
});

test("BL623-01 S-84 a newer package that asks for more than the installed one gets it from the person's confirmation of the preview, and not before", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    assert.equal(await storedAllow(h, ACCOUNT_USE), false, "the installed version does not ask to use the person's accounts, so nothing allows it");
    await h.install(signedPackage(publisher, upgradeAskingForAccountUse, { version: "1.1.0" }));
    assert.equal(await storedAllow(h, ACCOUNT_USE), true, "the person's confirmation of the newer package is their lasting allow of what it adds");
    await add(h, "two");
    assert.deepEqual(await notes(h), ["v2:two"], "the new version runs");
  } finally { await h.close(); }
});

// X-2a ⑤: a package's own effect list and the approval kept beside it are gone; what guards a newer package's extra permission is the
// install confirm chain alone (the person's consent, the preview the Host holds for them, the person's own entry). Until that chain is walked
// the permission service holds no allow of what the newer package adds, and the management "upgrade" only replays what is registered.
// The extra permission is one used only on a stored allow (`connections:use`, batch 113 P3): user 12-05 chose to test the refusal that remains.
test("S-84 X-2a a newer package asking for one more permission adds nothing while it is refused at the confirmation without consent, held only as a preview, or confirmed from an entry that is not the person's own, nor through the management upgrade, which replays only the registered definition; the person's confirmation adds it", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    await add(h, "one");
    const installed = await only(h), before = await h.data(installed.install_id);
    const unchanged = async (what: string) => {
      assert.equal(await storedAllow(h, ACCOUNT_USE), false, `${what}: the permission service holds no allow of the extra permission`);
      assert.deepEqual(await h.data(installed.install_id), before, `${what}: no record is written`);
      const now = await only(h);
      assert.deepEqual([now.version, now.state, now.install_id], ["1.0.0", "running", installed.install_id], `${what}: the installation is the one installed`);
    };
    const preview = async () => (await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle: signedPackage(publisher, upgradeAskingForAccountUse, { version: "1.1.0" }) }) as { preview_id: string }).preview_id;
    const confirm = { capability_id: pluginInstallActions.confirm.capability_id, version: 1 };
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
    assert.equal((await only(h)).version, "1.1.0");
  } finally { await h.close(); }
});

test("BL623-02 S-84 what is not an upgrade is refused and changes nothing: the same version, one that does not declare the upgrade, another publisher's package", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    await add(h, "one");
    const unchanged = async () => {
      const one = await only(h);
      assert.deepEqual([one.version, one.state], ["1.0.0", "running"]);
      assert.deepEqual(await notes(h), ["one"]);
    };
    await assert.rejects(h.install(signedPackage(publisher)), refused("plugin.upgrade_required"), "the same version again");
    await unchanged();
    await assert.rejects(h.install(signedPackage(publisher, upgrade(false), { version: "1.1.0" })), refused("plugin.upgrade_required"), "a package that does not say it can be upgraded to from this version");
    await unchanged();
    const consents = h.ledger.consents(PACKAGE_PLUGIN_ID);
    const other = newPublisher();
    await assert.rejects(h.install(signedPackage(other, undefined, { version: "2.0.0" })), refused("plugin.definition_conflict"), "another publisher's package of the same plugin");
    assert.deepEqual(h.ledger.consents(PACKAGE_PLUGIN_ID), consents, "and no consent was recorded on the way");
    await unchanged();
  } finally { await h.close(); }
});

/** What the install path has written so far: the recorded consents and the kept packages. */
const writtenIn = async (h: Host) => ({ consents: h.ledger.consents(PACKAGE_PLUGIN_ID).map(row => row.consent_id).sort(), dirs: (await readdir(join(h.home, "plugin-packages"))).sort() });
/** Installs as the person; answers the code it was refused with, and whether the consents or the kept packages changed. */
const installStep = (h: Host) => async (bundle: PluginPackageBundle) => {
  const before = await writtenIn(h);
  const code = await h.install(bundle).then(() => "installed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
  return { code, unchanged: isDeepStrictEqual(await writtenIn(h), before) };
};
/** The package declares it can be upgraded to from these versions, and reads and writes notes. */
const declaring = (...versions: string[]) => (_files: PackageFiles, manifest: PluginManifest) => {
  manifest.upgrade_compatibility = { compatible_from_versions: versions };
};

test("RAC-1839 S-84 BL-623 its own publisher's package of an installed plugin that is not an upgrade is refused at the confirmation with plugin.upgrade_required, before the package is kept: no new package on disk, and the installation and its data stay", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    await add(h, "one");
    const installed = await only(h), step = installStep(h);
    const results: Record<string, { code: string; unchanged: boolean }> = {};
    results["the same version, declaring it can be upgraded to from itself"] = await step(signedPackage(publisher, declaring("1.0.0")));
    results["an earlier version"] = await step(signedPackage(publisher, undefined, { version: "0.9.0" }));
    results["a later version that declares nothing"] = await step(signedPackage(publisher, upgrade(false), { version: "1.1.0" }));
    results["a later version that declares another source"] = await step(signedPackage(publisher, declaring("0.5.0"), { version: "1.2.0" }));
    const refusedUntouched = { code: "plugin.upgrade_required", unchanged: true };
    assert.deepEqual(results, Object.fromEntries(Object.keys(results).map(name => [name, refusedUntouched])), "refused, with no package kept");
    assert.deepEqual(await only(h), installed, "the installation is as it was");
    assert.deepEqual(await notes(h), ["one"], "and so is its data");
  } finally { await h.close(); }
});

// The person's switch-off is the partition's, kept with its member row in the project catalog (batch 109-3, user decision 2026-11-28), so the
// restart cases run in a project the catalog holds, as every project of a real Home is.
test("BL623-03 S-84 a signed plugin switched off keeps its data and stays off across a restart; switched on it runs again", mac, async () => {
  const h = await installedPackageHost({ catalog: true }), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    await add(h, "one");
    assert.deepEqual(await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID }), { plugin_id: PACKAGE_PLUGIN_ID, state: "disabled" });
    assert.equal((await only(h)).state, "disabled");
    assert.equal(await h.operation("notes.add"), undefined, "its actions are no longer offered");
    await h.reopen();
    assert.equal((await only(h)).state, "disabled", "a restart does not start it");
    assert.equal(await h.operation("notes.add"), undefined);
    assert.deepEqual(await h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID }), { plugin_id: PACKAGE_PLUGIN_ID, state: "running" });
    assert.ok(await h.operation("notes.add"), "its actions are offered again");
    await add(h, "two");
    assert.deepEqual(await notes(h), ["one", "two"], "its data was kept, and it works");
  } finally { await h.close(); }
});

async function upgradeWhileOff(restart: boolean) {
  const h = await installedPackageHost({ catalog: true }), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    await add(h, "one");
    await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
    if (restart) await h.reopen();
    await h.install(signedPackage(publisher, upgrade(), { version: "1.1.0" }));
    const after = await only(h);
    assert.deepEqual([after.version, after.state], ["1.1.0", "disabled"], "a new version never switches it on");
    assert.equal(await h.operation("notes.add"), undefined, "and offers no action");
    await h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID });
    await add(h, "two");
    assert.deepEqual(await notes(h), ["one", "v2:two"], "switched on, it is the new version, with the data it had");
  } finally { await h.close(); }
}

test("BL623-03 S-84 a signed plugin that is switched off can still be upgraded in the same run, and stays off", mac, () => upgradeWhileOff(false));
test("BL623-03 S-84 a signed plugin that is switched off can still be upgraded after a restart, and stays off", mac, () => upgradeWhileOff(true));

test("BL623-04 S-84 taking a signed plugin off keeps its data when the person says so, and deletes it when they do not", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    const { install_id } = await only(h);
    await add(h, "one");
    assert.deepEqual(await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true }), { plugin_id: PACKAGE_PLUGIN_ID, state: "uninstalled" });
    assert.deepEqual(await h.plugins(), [], "it is no longer installed");
    assert.equal(await h.operation("notes.add"), undefined, "its actions are gone");
    assert.notDeepEqual(await h.data(install_id), [], "its data was kept");
    await h.install(signedPackage(publisher));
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
  const inputs = { disable: { plugin_id: "x" }, enable: { plugin_id: "x", expected_installation: projectInstallation({ install_id: "x", installation_generation: "g", version: "1.0.0", manifest_digest: "digest" }) }, uninstall: { plugin_id: "x", keep_data: true, target: { install_id: "x", installation_generation: "g", version: "1.0.0", manifest_digest: "d" } } } as const;
  for (const name of ["disable", "enable", "uninstall"] as const) {
    const action: ActionReference = { capability_id: pluginControlActions[name].capability_id, version: 1 };
    for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
      assert.deepEqual((await actions.discover(person({ audience }))).filter(view => view.capability_id === action.capability_id), [], `${name}: ${audience} does not see it`);
      await assert.rejects(actions.invoke(person({ audience, user_action }), action, inputs[name]), error => error instanceof ActionError, `${name}: ${audience} cannot call it`);
    }
    await assert.rejects(actions.invoke(person(), action, inputs[name]), refused("actions.forbidden"), `${name}: the person's call without the entry's credential`);
    await assert.rejects(actions.invoke(person({ user_action, project_id: null }), action, inputs[name]), refused("actions.project_required"), `${name}: without a project`);
  }
  assert.equal(reached, 0, "no refusal got as far as the project");
  await actions.invoke(person({ user_action }), { capability_id: pluginControlActions.disable.capability_id, version: 1 }, inputs.disable);
  assert.equal(reached, 1, "the person with the entry's credential, in a project, does");
  // W1-b: a field the action does not define is dropped before the handler, so it is the person's plain call and reaches nothing more.
  await actions.invoke(person({ user_action }), { capability_id: pluginControlActions.disable.capability_id, version: 1 }, { ...inputs.disable, extra: "dropped-field" });
  assert.equal(reached, 2);
  assert.doesNotMatch(JSON.stringify(controlled), /dropped-field/u);
});

test("BL623-07 S-84 a plugin that did not come from a signed package is not touched by the three actions", mac, async () => {
  const h = await installedPackageHost();
  try {
    for (const plugin_id of ["goals", "de325989-5045-4369-9147-cd49f22a6534"]) {
      await assert.rejects(h.control("disable", { plugin_id }), refused("plugin.state_invalid"), plugin_id);
      await assert.rejects(h.control("uninstall", { plugin_id, keep_data: false }), refused("plugin.state_invalid"), plugin_id);
    }
  } finally { await h.close(); }
});
/** The files of one package the Host kept, replaced by another signed build of the same plugin, publisher and version. */
async function replaceKeptPackage(h: Host, bundle: PluginPackageBundle) {
  const root = join(h.home, "plugin-packages"), [directory] = await readdir(root), entry = bundle.payload.files.find(file => file.path === PLUGIN_PACKAGE_FILES.entry)!;
  // The store keeps its files read-only; the test puts a build that starts the same way and then refuses to start in their place.
  await chmod(join(root, directory!, "bundle.json"), 0o600);
  await chmod(join(root, directory!, PLUGIN_PACKAGE_FILES.entry), 0o600);
  await writeFile(join(root, directory!, "bundle.json"), JSON.stringify(bundle));
  await writeFile(join(root, directory!, PLUGIN_PACKAGE_FILES.entry), Buffer.from(entry.content_base64, "base64"));
}
/** The entrypoint that starts fine when it is first read and refuses to start from then on: how a kept package can fail a later start. */
const crashesOnStart = (files: PackageFiles) => { files[PLUGIN_PACKAGE_FILES.entry] = "throw new Error('boom');\n"; };
/**
 * One failed start leaves the installation crashed. Its own Runtime's failed recoveries consume the recovery budget and quarantine it.
 * The settings switch cannot recover a crashed installation.
 */
async function quarantine(h: Host, publisher: ReturnType<typeof newPublisher>, observed: ReturnType<typeof observeSignedPackageLifecycle>) {
  await h.install(signedPackage(publisher));
  await add(h, "one");
  assert.deepEqual(await notes(h), ["one"], "the installation holds business data");
  await replaceKeptPackage(h, signedPackage(publisher, crashesOnStart));
  await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
  await assert.rejects(h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID }));
  const crashed = await only(h), { runtime } = observed();
  assert.equal(crashed.state, "crashed");
  await assert.rejects(h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID }), refused("plugin.state_invalid"));
  for (const code of ["plugin.executor_failed", "plugin.executor_failed", "plugin.quarantined"])
    await assert.rejects(runtime.recover(crashed.install_id), refused(code));
  assert.equal((await only(h)).state, "quarantined");
}

test("RAC-2298 S-84 a quarantined signed-package plugin that meets a package that is not its upgrade is refused at the confirmation with plugin.upgrade_required, and nothing changes", mac, async t => {
  const h = await installedPackageHost(), publisher = newPublisher(), observed = observeSignedPackageLifecycle(t);
  try {
    await quarantine(h, publisher, observed);
    const installed = await only(h), consents = h.ledger.consents(PACKAGE_PLUGIN_ID), data = await h.data(installed.install_id);
    const directories = (await readdir(join(h.home, "plugin-packages"))).sort();
    assert.notDeepEqual(data, [], "the quarantined installation still holds its business data");
    await assert.rejects(h.install(signedPackage(publisher)), refused("plugin.upgrade_required"), "the same version again, after the quarantine");
    assert.deepEqual(await only(h), installed, "the installation is as it was, still quarantined");
    assert.deepEqual(h.ledger.consents(PACKAGE_PLUGIN_ID), consents, "and its recorded consents");
    assert.deepEqual((await readdir(join(h.home, "plugin-packages"))).sort(), directories, "and the kept package");
    assert.deepEqual(await h.data(installed.install_id), data, "and its private data");
  } finally { await h.close(); }
});

test("RAC-2298 S-84 a signed-package plugin whose kept package is gone that meets a package that is not its upgrade is still refused at the confirmation with plugin.upgrade_required, and nothing is kept", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher));
    await add(h, "one");
    assert.deepEqual(await notes(h), ["one"], "the installation holds business data");
    const consents = h.ledger.consents(PACKAGE_PLUGIN_ID), data = await h.data((await only(h)).install_id);
    assert.notDeepEqual(data, [], "the installation's private data is not empty");
    const root = join(h.home, "plugin-packages"), [directory] = await readdir(root), kept = join(root, directory!);
    for (const file of await readdir(kept)) await unlink(join(kept, file));
    // The listing reads the kept package (#1642), so the installation as it was is the one seen once that package is gone.
    const installed = await only(h);
    await assert.rejects(h.install(signedPackage(publisher)), refused("plugin.upgrade_required"), "the same version again, with the kept package gone");
    assert.deepEqual(await only(h), installed, "the installation is as it was");
    assert.deepEqual(h.ledger.consents(PACKAGE_PLUGIN_ID), consents, "and its recorded consents");
    assert.deepEqual((await readdir(root)).sort(), [directory], "and the packages kept for it");
    assert.deepEqual(await readdir(kept), [], "with nothing written back");
    assert.deepEqual(await h.data(installed.install_id), data, "and its private data");
  } finally { await h.close(); }
});

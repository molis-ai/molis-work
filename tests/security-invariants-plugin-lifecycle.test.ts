import assert from "node:assert/strict";
import { chmod, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { SANDBOX_PACKAGE_FILES, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, SandboxPackageStore, pluginControlActions, pluginInstallProvider } from "@molis-ai/molis-work-app-local-host";
import { PACKAGE_PLUGIN_ID, newPublisher, signedPackage } from "./fixtures/sandbox-package.js";
import { caller, installedPackageHost, mac, observeSignedPackageLifecycle, projectInstallation, readsAndWrites } from "./fixtures/signed-package-host.js";

// BL-623 (ac-trust, S-84): what the person does with a plugin installed from a signed package once it is installed. A newer package of the same
// plugin and publisher is its upgrade (the install path, preview then confirm); switching it off and on and taking it off are three actions of
// the person's own, `plugins.installed.{disable,enable,uninstall}@1`. BL623-01 an upgrade keeps the installation and its data and runs the new
// code; BL623-02 what is not an upgrade is refused and changes nothing; BL623-03 switching off keeps the data and stays off across a restart,
// switching on runs it again; BL623-04 taking it off keeps or deletes the data as the person says; BL623-05 a publisher taken back cannot be
// switched on or upgraded but can be taken off; BL623-06 only the person, in a project, reaches the three actions; BL623-07 a plugin that did not
// come from a signed package is not touched by them.

const V2 = `export const operations = {
  'notes.list': async (_input, sdk) => JSON.parse((await sdk.storage.get('notes')) ?? '[]'),
  'notes.add': async (input, sdk) => { const notes = JSON.parse((await sdk.storage.get('notes')) ?? '[]'); notes.push({ id: String(notes.length + 1), text: 'v2:' + input.text }); await sdk.storage.set('notes', JSON.stringify(notes)); return true; }
};\n`;
/** The package of version 1.1.0 that declares it can be upgraded to from 1.0.0, and runs other code. */
const upgrade = (declare = true) => (files: Parameters<typeof readsAndWrites>[0], manifest: { upgrade_compatibility?: { compatible_from_versions: string[] } }) => {
  readsAndWrites(files); files[SANDBOX_PACKAGE_FILES.entrypoint] = V2;
  if (declare) manifest.upgrade_compatibility = { compatible_from_versions: ["1.0.0"] };
};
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
    await h.install(signedPackage(publisher, readsAndWrites));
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
    await assert.rejects(add(h, "one"), error => error instanceof Error, "the installed version declares only a write, so its reading is refused");
    await h.install(signedPackage(publisher, upgrade(), { version: "1.1.0" }));
    await add(h, "two");
    assert.deepEqual(await notes(h), ["v2:two"], "the new version, which declares the read as well, runs with what the person agreed to");
  } finally { await h.close(); }
});

test("BL623-02 S-84 what is not an upgrade is refused and changes nothing: the same version, one that does not declare the upgrade, another publisher's package", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher, readsAndWrites));
    await add(h, "one");
    const unchanged = async () => {
      const one = await only(h);
      assert.deepEqual([one.version, one.state], ["1.0.0", "running"]);
      assert.deepEqual(await notes(h), ["one"]);
    };
    await assert.rejects(h.install(signedPackage(publisher, readsAndWrites)), refused("plugin.upgrade_required"), "the same version again");
    await unchanged();
    await assert.rejects(h.install(signedPackage(publisher, upgrade(false), { version: "1.1.0" })), refused("plugin.upgrade_required"), "a package that does not say it can be upgraded to from this version");
    await unchanged();
    const pins = h.ledger.publishers();
    const other = newPublisher();
    await assert.rejects(h.install(signedPackage(other, readsAndWrites, { version: "2.0.0" })), refused("plugin.definition_conflict"), "another publisher's package of the same plugin");
    assert.deepEqual(h.ledger.publishers(), pins, "and that publisher was not pinned on the way");
    await unchanged();
  } finally { await h.close(); }
});

/** What the install path has written so far: the pinned publishers and the kept packages. */
const writtenIn = async (h: Host) => ({ pins: h.ledger.publishers().map(pin => pin.key_id).sort(), dirs: (await readdir(join(h.home, "plugin-packages"))).sort() });
/** Installs as the person; answers the code it was refused with, and whether the pins or the kept packages changed. */
const installStep = (h: Host) => async (bundle: PluginPackageBundle) => {
  const before = await writtenIn(h);
  const code = await h.install(bundle).then(() => "installed", (error: unknown) => error instanceof ActionError ? error.code : String(error));
  return { code, unchanged: isDeepStrictEqual(await writtenIn(h), before) };
};
/** The package declares it can be upgraded to from these versions, and reads and writes notes. */
const declaring = (...versions: string[]) => (files: Parameters<typeof readsAndWrites>[0], manifest: { upgrade_compatibility?: { compatible_from_versions: string[] } }) => {
  readsAndWrites(files); manifest.upgrade_compatibility = { compatible_from_versions: versions };
};

test("RAC-1838 S-75 S-84 another publisher's package whose plugin id is on the dotted path of the installed plugin's is refused at the confirmation with plugin.id_namespace_conflict, before its publisher is pinned or the package is kept; once the plugin is taken off, the id is free", mac, async () => {
  const h = await installedPackageHost(), a = newPublisher(), b = newPublisher();
  try {
    await h.install(signedPackage(a, readsAndWrites));
    const installed = await only(h), step = installStep(h);
    const results: Record<string, { code: string; unchanged: boolean }> = {};
    results["below the installed id"] = await step(signedPackage(b, readsAndWrites, { pluginId: `${PACKAGE_PLUGIN_ID}.extra` }));
    results["above the installed id"] = await step(signedPackage(b, readsAndWrites, { pluginId: "7dbf91a7-59c1-407d-97e9-67ad0b76db20" }));
    const refusedUntouched = { code: "plugin.id_namespace_conflict", unchanged: true };
    assert.deepEqual(results, { "below the installed id": refusedUntouched, "above the installed id": refusedUntouched }, "refused, with no publisher pinned and no package kept");
    assert.deepEqual(await only(h), installed, "the installation is as it was");
    await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: false });
    await h.install(signedPackage(b, readsAndWrites, { pluginId: `${PACKAGE_PLUGIN_ID}.extra` }));
  } finally { await h.close(); }
});

test("RAC-1839 S-84 BL-623 its own publisher's package of an installed plugin that is not an upgrade is refused at the confirmation with plugin.upgrade_required, before the package is kept: no new package on disk, and the installation and its data stay", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher, readsAndWrites));
    await add(h, "one");
    const installed = await only(h), step = installStep(h);
    const results: Record<string, { code: string; unchanged: boolean }> = {};
    results["the same version, declaring it can be upgraded to from itself"] = await step(signedPackage(publisher, declaring("1.0.0")));
    results["an earlier version"] = await step(signedPackage(publisher, readsAndWrites, { version: "0.9.0" }));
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
    await h.install(signedPackage(publisher, readsAndWrites));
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
    await h.install(signedPackage(publisher, readsAndWrites));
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
    await h.install(signedPackage(publisher, readsAndWrites));
    const { install_id } = await only(h);
    await add(h, "one");
    assert.deepEqual(await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true }), { plugin_id: PACKAGE_PLUGIN_ID, state: "uninstalled" });
    assert.deepEqual(await h.plugins(), [], "it is no longer installed");
    assert.equal(await h.operation("notes.add"), undefined, "its actions are gone");
    assert.notDeepEqual(await h.data(install_id), [], "its data was kept");
    await h.install(signedPackage(publisher, readsAndWrites));
    assert.deepEqual(await notes(h), ["one"], "installed again, it finds what it kept");
    const again = (await only(h)).install_id;
    await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: false });
    assert.deepEqual(await h.plugins(), []);
    assert.deepEqual(await h.data(again), [], "its data was deleted");
  } finally { await h.close(); }
});

test("BL623-05 S-84 S-87 a plugin of a publisher taken back cannot be switched on or upgraded, and the person can still take it off", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher, readsAndWrites));
    const { install_id } = await only(h);
    await add(h, "one");
    h.service().revokePublisher(publisher.identity);
    await assert.rejects(h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID }), refused("plugin.publisher_revoked"));
    await assert.rejects(h.install(signedPackage(publisher, upgrade(), { version: "1.1.0" })), refused("plugin.publisher_revoked"));
    assert.notDeepEqual(await h.data(install_id), [], "its data is still there");
    assert.deepEqual(await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: false }), { plugin_id: PACKAGE_PLUGIN_ID, state: "uninstalled" });
    assert.deepEqual(await h.data(install_id), [], "taken off, its data deleted as the person said");
  } finally { await h.close(); }
});

test("BL623-06 S-84 only the person in a project reaches the three actions: an Agent, MCP, a workflow, a plugin, a call without the entry's credential and one without a project are refused, and nothing is reached", async () => {
  let reached = 0;
  const controlled: unknown[] = [];
  const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), packages: new SandboxPackageStore("/nonexistent"), installInProject: async () => undefined, installed: async () => [],
    control: async (...args: unknown[]) => { reached += 1; controlled.push(args); return { state: "disabled" }; } });
  const actions = new ActionService();
  actions.registerProvider(pluginInstallProvider(service));
  const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", project_id: "project-one", permissions: PLUGIN_INSTALL_PERMISSIONS, ...extra });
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
  const root = join(h.home, "plugin-packages"), [directory] = await readdir(root), entry = bundle.payload.files.find(file => file.path === SANDBOX_PACKAGE_FILES.entrypoint)!;
  // The store keeps its files read-only; the test puts a build that starts the same way and then refuses to start in their place.
  await chmod(join(root, directory!, "bundle.json"), 0o600);
  await chmod(join(root, directory!, SANDBOX_PACKAGE_FILES.entrypoint), 0o600);
  await writeFile(join(root, directory!, "bundle.json"), JSON.stringify(bundle));
  await writeFile(join(root, directory!, SANDBOX_PACKAGE_FILES.entrypoint), Buffer.from(entry.content_base64, "base64"));
}
/** The entrypoint that starts fine when it is first read and refuses to start from then on: how a kept package can fail a later start. */
const crashesOnStart = (files: Parameters<typeof readsAndWrites>[0]) => { files[SANDBOX_PACKAGE_FILES.entrypoint] = "throw new Error('boom');\n"; };
/**
 * One failed start leaves the installation crashed. Its own Runtime's failed recoveries consume the recovery budget and quarantine it.
 * The settings switch cannot recover a crashed installation.
 */
async function quarantine(h: Host, publisher: ReturnType<typeof newPublisher>, observed: ReturnType<typeof observeSignedPackageLifecycle>) {
  await h.install(signedPackage(publisher, readsAndWrites));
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
    const installed = await only(h), pins = h.ledger.publishers(), data = await h.data(installed.install_id);
    const directories = (await readdir(join(h.home, "plugin-packages"))).sort();
    assert.notDeepEqual(data, [], "the quarantined installation still holds its business data");
    await assert.rejects(h.install(signedPackage(publisher, readsAndWrites)), refused("plugin.upgrade_required"), "the same version again, after the quarantine");
    assert.deepEqual(await only(h), installed, "the installation is as it was, still quarantined");
    assert.deepEqual(h.ledger.publishers(), pins, "and its publisher's pin");
    assert.deepEqual((await readdir(join(h.home, "plugin-packages"))).sort(), directories, "and the kept package");
    assert.deepEqual(await h.data(installed.install_id), data, "and its private data");
  } finally { await h.close(); }
});

test("RAC-2298 S-84 a signed-package plugin whose kept package is gone that meets a package that is not its upgrade is still refused at the confirmation with plugin.upgrade_required, and nothing is kept", mac, async () => {
  const h = await installedPackageHost(), publisher = newPublisher();
  try {
    await h.install(signedPackage(publisher, readsAndWrites));
    await add(h, "one");
    assert.deepEqual(await notes(h), ["one"], "the installation holds business data");
    const pins = h.ledger.publishers(), data = await h.data((await only(h)).install_id);
    assert.notDeepEqual(data, [], "the installation's private data is not empty");
    const root = join(h.home, "plugin-packages"), [directory] = await readdir(root), kept = join(root, directory!);
    for (const file of await readdir(kept)) await unlink(join(kept, file));
    // The listing reads the kept package (#1642), so the installation as it was is the one seen once that package is gone.
    const installed = await only(h);
    await assert.rejects(h.install(signedPackage(publisher, readsAndWrites)), refused("plugin.upgrade_required"), "the same version again, with the kept package gone");
    assert.deepEqual(await only(h), installed, "the installation is as it was");
    assert.deepEqual(h.ledger.publishers(), pins, "and its publisher's pin");
    assert.deepEqual((await readdir(root)).sort(), [directory], "and the packages kept for it");
    assert.deepEqual(await readdir(kept), [], "with nothing written back");
    assert.deepEqual(await h.data(installed.install_id), data, "and its private data");
  } finally { await h.close(); }
});

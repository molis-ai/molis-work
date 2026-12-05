// @requires-platform darwin
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { PLUGIN_PACKAGE_FILES, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInstalledView, PluginUninstallTarget, ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { SqlitePluginPrivateStorage, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { MolisWorkLocalHost, pluginControlActions, pluginInstallActions, PluginPackageStore, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { PACKAGE_PLUGIN_ID, newPublisher, signedPackage, withOwnerFiles, withStage } from "./fixtures/code-package.js";
import { homePackage, mac, operate, operationsOf, person, ref, runtimeStore } from "./fixtures/home-sandbox.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { installedPackageHost, projectInstallation } from "./fixtures/signed-package-host.js";

// BL-915, S-94: a signed sandbox installation comes off from its trusted row alone. Its package is not read, so one that is gone or altered is
// taken off from the project's settings door like any other (B27-UN-01); the request names the row's installation and nothing newer is touched
// on its account (B27-UN-03); a clean-up that did not finish keeps the row listed, stopped, with its first data choice, until the person retries
// it, and a finished one asked again answers as it is (B27-UN-04). A signed package with code is installed into a project's partition only
// (batch 109-3): the cases that took one off at the Home's door take it off at the project's, from the Home's one install table.

type Failure = { code?: string; status?: number };
const failsWith = (code: string) => (error: Failure) => error.code === code;
const keptPackageDirectory = (home: string) => {
  const root = join(home, "plugin-packages"), [directory] = readdirSync(root);
  return join(root, directory!);
};
/** Another entrypoint in place of the signed one: the package no longer checks against what was installed. */
const alterEntrypoint = (home: string) => {
  const entry = join(keptPackageDirectory(home), PLUGIN_PACKAGE_FILES.entry);
  chmodSync(entry, 0o600); writeFileSync(entry, "export const operations = {};\n");
};

/** A Host with one project served as the person's browser reaches it; packages go in and come off at that project's settings door. */
async function projectRig(t: TestContext) {
  // Registered before the Test Home's own clean-up, which removes the Home: a reopened Host is closed while its Home is still there.
  let closeLive = async () => {};
  t.after(() => closeLive());
  const root = await openTestHome(t);
  const project = await root.createProject("Package removal");
  let host: MolisWorkLocalHost = root.host;
  let served: { web: typeof root.web; origin: string; controlToken: string; close(): Promise<void> } = root;
  closeLive = async () => {
    await served.close();
    await host.close();
  };
  const door = `/projects/${project.project_id}/api/plugin-trust`, caller = person(project.project_id), client = () => host.actionClient(project.reference);
  const install = async (bundle: PluginPackageBundle) => {
    const preview = await client().invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
    return client().invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  };
  const row = async () => (await served.web.get<{ plugins: ProjectPluginInstalledView[] }>(door + "/overview")).plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID);
  const uninstall = (body: { keep_data?: boolean; target?: PluginUninstallTarget | undefined }) =>
    served.web.post<{ plugin_id: string; state: string }>(door + "/installed/uninstall", { plugin_id: PACKAGE_PLUGIN_ID, ...body });
  const enable = async () => {
    const listed = await row();
    return served.web.post(door + "/installed/enable", { plugin_id: PACKAGE_PLUGIN_ID, ...listed ? { expected_installation: projectInstallation(listed) } : {} });
  };
  const add = async (text: string) => operate(client(), caller, await operationsOf(client(), caller), "notes.add", { text });
  const offered = async () => (await operationsOf(client(), caller)).length;
  /** The installation's private data in the project. */
  const data = (installId: string) => host.withProject(project.reference, runtime => new SqlitePluginPrivateStorage(runtime.store.db).snapshotInstallationData(installId));
  /** The installation's row in the Home's one install table. */
  const record = (installId: string) => runtimeStore(root.home, db => new SqlitePluginRuntimeRepository(db).get(installId)!);
  /** A POST as the page sends it, with headers of the caller's choosing. */
  const raw = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(served.origin + path, { method: "POST", body: JSON.stringify(body),
    headers: { origin: served.origin, "content-type": "application/json", "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers } });
  return { home: root.home, door, install, row, uninstall, enable, add, offered, data, record, raw, get web() { return served.web; },
    async reopen() {
      await served.close();
      await host.close();
      host = new MolisWorkLocalHost({ homeDirectory: root.home, completeText: null });
      served = await serveTestHost(null, { home: root.home, host });
    } };
}

for (const damage of ["missing", "altered"] as const) {
  test(`B27-UN-01 S-94 a package whose kept package is ${damage} is listed with its code and comes off from its trusted row`, mac, async t => {
    const r = await projectRig(t);
    await r.install(signedPackage(newPublisher()));
    await r.add("before the damage");
    const installId = (await r.row())!.install_id;
    assert.notDeepEqual(await r.data(installId), []);
    if (damage === "missing") rmSync(join(r.home, "plugin-packages"), { recursive: true, force: true }); else alterEntrypoint(r.home);
    await r.reopen();

    const listed = await r.row();
    assert.ok(listed, "still listed");
    assert.equal(listed.recovery_error, damage === "missing" ? "plugin.package_missing" : "plugin.package_invalid");
    assert.equal(await r.offered(), 0, "nothing of it is offered");
    await assert.rejects(r.enable(), (error: Failure) => typeof error.code === "string" && error.status !== 500);
    const target = listed.uninstall_target;
    assert.ok(target);
    assert.deepEqual([target.install_id, target.installation_generation], [installId, r.record(installId).installation_generation]);

    // B27-UN-03: a request naming another installation of the row is refused, and nothing is withdrawn or cleaned.
    await assert.rejects(r.uninstall({ keep_data: false, target: { ...target, installation_generation: "an-earlier-one" } }), failsWith("plugin.install_replaced"));
    await assert.rejects(r.uninstall({ keep_data: false, target: { ...target, version: "0.9.0" } }), failsWith("plugin.install_replaced"));
    assert.notDeepEqual(await r.data(installId), [], "the refused requests deleted nothing");
    assert.equal((await r.row())?.state, listed.state);

    const removed = await r.uninstall({ keep_data: false, target });
    assert.deepEqual(removed, { plugin_id: PACKAGE_PLUGIN_ID, state: "uninstalled" }, "it has no library or binding to keep, so nothing is reported");
    assert.equal(await r.row(), undefined, "gone from the list");
    assert.deepEqual(await r.data(installId), [], "its private data went as the person chose");
    const tombstone = r.record(installId);
    assert.deepEqual([tombstone.state, tombstone.last_error_code, tombstone.retain_private_data], ["uninstalled", null, false]);

    // B27-UN-04: the same request again answers as it is: the tombstone is not written again.
    const again = await r.uninstall({ keep_data: false, target });
    assert.equal(again.state, "uninstalled");
    assert.deepEqual(r.record(installId), tombstone, "replayed, nothing changed");
    await assert.rejects(r.uninstall({ keep_data: false, target: { ...target, install_id: "another-installation" } }), failsWith("plugin.state_invalid"));
  });
}

test("B27-UN-01 S-94 a project package whose kept package is gone is listed with its code and comes off at the project settings door, its data kept", mac, async () => {
  const h = await installedPackageHost();
  try {
    await h.install(signedPackage(newPublisher()));
    const { install_id } = (await h.plugins())[0]!;
    const caller = { ...h.person };
    const views = async () => (await h.client.discover(caller)).filter(view => view.provider.plugin_id === PACKAGE_PLUGIN_ID);
    await operate(h.client, caller, await views(), "notes.add", { text: "kept" });
    const before = await h.data(install_id);
    assert.notDeepEqual(before, []);
    rmSync(join(h.home, "plugin-packages"), { recursive: true, force: true });
    await h.reopen();

    const rows = async () => (await h.client.invoke(h.person, { capability_id: pluginInstallActions.installed.capability_id, version: pluginInstallActions.installed.version }, {}) as
      { plugins: PluginInstalledView[] }).plugins.filter(item => item.plugin_id === PACKAGE_PLUGIN_ID);
    const [listed] = await rows();
    assert.equal(listed?.recovery_error, "plugin.package_missing");
    assert.equal((await views()).length, 0, "nothing of it is offered");
    assert.deepEqual(await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true }), { plugin_id: PACKAGE_PLUGIN_ID, state: "uninstalled" });
    assert.deepEqual(await rows(), [], "gone from the list");
    assert.deepEqual(await h.data(install_id), before, "its data was kept, as the person chose");
  } finally { await h.close(); }
});

test("B27-UN-03 S-94 an old request does not take off the installation that replaced it, and a plugin's page cannot take one off", mac, async t => {
  const r = await projectRig(t), publisher = newPublisher();
  await r.install(signedPackage(publisher));
  const first = (await r.row())!.uninstall_target!;
  await r.uninstall({ keep_data: true, target: first });
  await r.install(signedPackage(publisher));
  await r.add("the new installation's");
  const second = (await r.row())!.uninstall_target!;
  assert.equal(second.install_id, first.install_id, "kept data: the same install id");
  assert.notEqual(second.installation_generation, first.installation_generation, "a new generation");
  await assert.rejects(r.uninstall({ keep_data: false, target: first }), failsWith("plugin.install_replaced"));
  assert.equal((await r.row())?.state, "running", "the new installation is running");
  assert.ok(await r.offered() > 0, "and its actions were not withdrawn");
  assert.notDeepEqual(await r.data(second.install_id), [], "nor its data deleted");
  // A plugin's own page is not the person (S-94).
  // A page of a plugin in the personal space (Cognia runs there once added, batch 108).
  await addProjectPlugin(r.web, PERSONAL_SPACE_PROJECT_ID, "cognia");
  const opened = await r.raw(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/host/plugin-pages`, { plugin_id: "1057ecf4-58a6-4c70-9d49-8f55c16483f6" });
  assert.equal(opened.status, 200, await opened.clone().text());
  const page = { "x-molis-plugin-page": (await opened.json() as { page_id: string }).page_id };
  const refused = await r.raw(r.door + "/installed/uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: false, target: second }, page);
  assert.equal(refused.status, 403, await refused.clone().text());
  assert.equal((await refused.json() as Failure).code, "actions.forbidden");
  assert.equal((await r.row())?.state, "running", "still running");
});

test("B27-UN-04 S-94 a clean-up that did not finish keeps the row listed with its first choice; the other choice, a reinstall and an enable are refused; the retry finishes it", mac, async t => {
  const r = await projectRig(t), publisher = newPublisher();
  await r.install(signedPackage(publisher, withOwnerFiles));
  await r.add("to be deleted");
  const target = (await r.row())!.uninstall_target!, installId = target.install_id;
  // The plugin declares its own files, so its clean-up removes their folder (S-64); that folder (keyed by its UUID) resolves outside the
  // Home: the clean-up refuses it and stops there.
  const external = mkdtempSync(join(tmpdir(), "bl915-outside-")), parent = join(r.home, "plugin-files"), held = parent + "-held";
  t.after(() => rmSync(external, { recursive: true, force: true }));
  mkdirSync(join(external, PACKAGE_PLUGIN_ID));
  const moved = existsSync(parent);
  if (moved) renameSync(parent, held);
  symlinkSync(external, parent);
  await assert.rejects(r.uninstall({ keep_data: false, target }), failsWith("plugin.declaration_invalid"));
  const pending = await r.row();
  assert.ok(pending, "still listed");
  assert.equal(pending.pending_keep_data, false, "with the first data choice");
  assert.equal(await r.offered(), 0, "and stopped");
  const record = r.record(installId);
  assert.deepEqual([record.state, record.last_error_code], ["uninstalled", "plugin.uninstall_cleanup_pending"]);

  await assert.rejects(r.uninstall({ keep_data: true, target: pending.uninstall_target }), failsWith("plugin.state_invalid"), "the other choice is not a retry");
  await assert.rejects(r.enable(), (error: Failure) => error.status !== 500 && error.code !== undefined);
  await assert.rejects(r.install(signedPackage(publisher, withOwnerFiles)), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "nor a reinstall");
  await assert.rejects(r.install(signedPackage(publisher, withOwnerFiles, { version: "1.1.0" })), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "nor an upgrade");
  assert.deepEqual(r.record(installId), record, "none of those changed the row");

  unlinkSync(parent); if (moved) renameSync(held, parent);
  await r.reopen();
  const after = await r.row();
  assert.equal(after?.pending_keep_data, false, "listed again after a restart");
  const finished = await r.uninstall({ keep_data: false, target: after!.uninstall_target });
  assert.equal(finished.state, "uninstalled");
  assert.equal(await r.row(), undefined);
  assert.deepEqual(await r.data(installId), [], "the retry deleted its data");
  assert.equal(r.record(installId).last_error_code, null);
  await r.install(signedPackage(publisher, withOwnerFiles));
  assert.equal((await r.row())?.state, "running", "and it can be installed again");
});

test("B27-UN-04 S-94 a package that declares no files: while its clean-up has not finished, a reinstall and an upgrade are refused too; the retry finishes it", mac, async t => {
  const r = await projectRig(t), publisher = newPublisher();
  await r.install(signedPackage(publisher));
  await r.add("to be deleted");
  const target = (await r.row())!.uninstall_target!, installId = target.install_id;
  // It declares no files, so its clean-up never opens a folder under `plugin-files/` (S-64); it does read the Home's connection store for the
  // plugin's image slots. Another connection writes to that store, so the Home's held one opens it again, and the file cannot be opened: the
  // clean-up stops before it takes anything.
  withConnectorConnections(r.home, () => undefined);
  const store = join(r.home, "connectors", "connectors.db");
  const other = new DatabaseSync(store);
  try { other.exec("CREATE TABLE fixture_touch (x); DROP TABLE fixture_touch;"); } finally { other.close(); }
  const mode = statSync(store).mode & 0o7777;
  chmodSync(store, 0o000);
  try {
    await assert.rejects(r.uninstall({ keep_data: false, target }), failsWith("actions.execution_failed"), "the clean-up could not finish");
  } finally { chmodSync(store, mode); }
  const pending = await r.row();
  assert.ok(pending, "still listed");
  assert.equal(pending.pending_keep_data, false, "with the first data choice");
  const record = r.record(installId);
  assert.deepEqual([record.state, record.last_error_code], ["uninstalled", "plugin.uninstall_cleanup_pending"]);
  assert.notDeepEqual(await r.data(installId), [], "nothing was taken");

  await assert.rejects(r.install(signedPackage(publisher)), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "a reinstall is refused");
  await assert.rejects(r.install(signedPackage(publisher, undefined, { version: "1.1.0" })), (error: Failure) => error.code === "plugin.uninstall_cleanup_pending", "and an upgrade");
  assert.deepEqual(r.record(installId), record, "neither changed the row");

  const finished = await r.uninstall({ keep_data: false, target: pending.uninstall_target });
  assert.equal(finished.state, "uninstalled");
  assert.equal(await r.row(), undefined);
  assert.deepEqual(await r.data(installId), [], "the retry deleted its data");
  assert.equal(r.record(installId).last_error_code, null);
  await r.install(signedPackage(publisher));
  assert.equal((await r.row())?.state, "running", "and it can be installed again");
});

// A signed package with code is installed into a project's partition only (batch 109-3): the Home door's repair has no such package to repair.
for (const scope of ["project"] as Array<"home" | "project">) test(`B47-F3 S-94 ${scope} package repair keeps the exact installation and its data`, mac, async t => {
  const root = await openTestHome(t), publisher = newPublisher();
  const project = await root.createProject("Package recovery");
  let host = root.host, served = root;
  const reopen = async () => {
    await served.close();
    await host.close();
    host = new MolisWorkLocalHost({ homeDirectory: root.home, completeText: null });
    const web = await serveTestHost(null, { home: root.home, host });
    served = { ...root, ...web };
  };
  const prefix = "/projects/" + project.project_id, settings = prefix + "/api/plugin-trust", homeDoor = "/api/settings/plugin-permissions";
  const getRow = async () => (scope === "home"
    ? await served.web.post<{ plugins: PluginInstalledView[] }>(homeDoor + "/list", {})
    : await served.web.get<{ plugins: PluginInstalledView[] }>(settings + "/overview")).plugins.find(row => row.plugin_id === PACKAGE_PLUGIN_ID);
  try {
    const bundle = scope === "home" ? homePackage(publisher) : signedPackage(publisher, withStage);
    const caller = person(project.project_id), client = () => host.actionClient(project.reference);
    const operation = async (name: string, input: Record<string, unknown>) => operate(client(), caller, await operationsOf(client(), caller), name, input);
    const preview = await client().invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
    await client().invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
    if (scope === "home") await addProjectPlugin(served.web, project.project_id, PACKAGE_PLUGIN_ID);
    await operation("notes.add", { text: "kept in place" });
    const approved = (await getRow())!.permissions;
    const before = new PluginPackageStore(root.home).load(PACKAGE_PLUGIN_ID, publisher.identity, "1.0.0");
    await served.close();
    await host.close();
    const needsFile = scope === "home", entry = join(before.directory, PLUGIN_PACKAGE_FILES.entry);
    if (needsFile) rmSync(before.directory, { recursive: true });
    else unlinkSync(entry);
    await reopen();

    const row = (await getRow())!, target = row.uninstall_target!;
    const path = scope === "home" ? homeDoor + "/repair" : settings + "/installed/repair";
    const repair = (body: Record<string, unknown> = {}) => served.web.post(path, { plugin_id: PACKAGE_PLUGIN_ID, target, ...body });
    assert.equal(row.recovery_error, "plugin.package_missing");
    const html = await (await fetch(new URL(prefix + "/", served.origin), { headers: { "accept-language": "zh" } })).text();
    assert.match(html, /装回这一版/);
    assert.ok(html.includes('data-package-repair="' + scope + '"'));
    const outside = newPublisher(), other = scope === "home" ? homePackage(outside) : signedPackage(outside, withStage);
    if (scope === "project") await assert.rejects(client().invoke(caller, ref(pluginControlActions.repair), { plugin_id: PACKAGE_PLUGIN_ID, target }), failsWith("actions.forbidden"));
    await assert.rejects(repair({ target: { ...target, version: "2.0.0" }, bundle }), failsWith("plugin.install_replaced"));
    await assert.rejects(repair({ bundle: other }), failsWith("plugin.signer_mismatch"));
    assert.equal(existsSync(entry), false, "a refused repair wrote no entrypoint");
    const browser = await ChromeHarness.start(root.home, { executable: requiredHeadlessTestBrowser() });
    try {
      const page = await browser.page(), surface = PACKAGE_PLUGIN_ID;
      const form = `[data-package-repair="${scope}"]`;
      await page.viewport(1280, 850);
      await page.command("Page.navigate", { url: served.origin + prefix + "/?openSurface=" + surface });
      await page.wait(`document.querySelector('${form}')?.getClientRects().length > 0`);
      if (needsFile) {
        const file = join(root.home, "original-package.json");
        writeFileSync(file, JSON.stringify(bundle));
        const { root: document } = await page.command<{ root: { nodeId: number } }>("DOM.getDocument");
        const input = await page.command<{ nodeId: number }>("DOM.querySelector", { nodeId: document.nodeId, selector: form + " input[type=file]" });
        await page.command("DOM.setFileInputFiles", { nodeId: input.nodeId, files: [file] });
      }
      await page.command("Page.enable");
      const reopened = Promise.withResolvers<void>();
      const stop = browser.on("Page.frameNavigated", (params, session) => {
        const frame = params.frame as { parentId?: string; url: string };
        if (session === page.sessionId && !frame.parentId && frame.url.startsWith(served.origin + prefix)) reopened.resolve();
      });
      try {
        await page.click(form + ' button[type="submit"]');
        await reopened.promise;
        await page.wait(`!document.querySelector('${form}') && !!document.querySelector('[data-work-surface="${surface}"]')`);
      } finally { stop(); }
    } finally { await browser.close(); }
    const repaired = (await getRow())!;
    assert.equal(repaired.recovery_error, null);
    assert.deepEqual(repaired.uninstall_target, target);
    assert.deepEqual(repaired.permissions, approved);
    assert.deepEqual(await operation("notes.list", {}), [{ id: "1", text: "kept in place" }]);
    await reopen();
    assert.equal((await getRow())?.state, "running");
  } finally {
    await served.close();
    await host.close();
  }
});

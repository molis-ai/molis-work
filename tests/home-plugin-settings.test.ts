// @requires-platform darwin
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { SANDBOX_PACKAGE_FILES, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SandboxPluginContract } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import type { PluginInstalledView, ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { HomeConsentLedger, MolisWorkLocalHost, molisWorkHostProjectReference, pluginInstallActions, type MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { CONTENT_PLUGIN_ID, signedContentPackage } from "./fixtures/content-package.js";
import { PACKAGE_PLUGIN_ID, newPublisher, signedPackage } from "./fixtures/sandbox-package.js";
import { SECOND_PLUGIN_ID, fixture, mac, operate, operationsOf, person, ref } from "./fixtures/home-sandbox.js";
import { projectInstallation } from "./fixtures/signed-package-host.js";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";

// BL-715 (PG-011, S-94; specs/archive/repository-anti-corruption/slices/bl628-sandboxed-home-plugins.md): what the settings page tells the person about the
// signed packages they installed, and what the person can do with them from there. Since batch 109-3 a signed package is installed in a partition
// (the personal space or a project), never as the Home's own instance: a package asking for the Home is refused at its preview (S-84), the Host
// settings door only lists the Home's own parts and has no lifecycle (RAC-2604), and a package is switched off, on and taken off at the settings
// door of the partition it is in. The lists say why a package is not running (RAC-2601, RAC-2607), the personal space's list is reconciled against
// the publishers the person took back before it is read (RAC-2602), and a package is switched off and on and taken off through its partition's
// door (RAC-2605). The refusals of those doors are in security-invariants-plugin-permissions*.test.ts.

/** Takes the kept packages of one plugin off the disk, as when a Home was copied without them; the Host must be closed. */
function dropKeptPackage(home: string, pluginId: string): void {
  for (const name of readdirSync(join(home, "plugin-packages"))) {
    const bundle = JSON.parse(readFileSync(join(home, "plugin-packages", name, "bundle.json"), "utf8")) as PluginPackageBundle;
    if (bundle.payload.manifest.plugin_uuid === pluginId) rmSync(join(home, "plugin-packages", name), { recursive: true, force: true });
  }
}

/** The fixture package for a partition. Its `notes.add` reads the notes it adds to, so the contract says so. */
const notesPackage = (): PluginPackageBundle => signedPackage(newPublisher(), files => {
  const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
  contract.operations.find(operation => operation.id === "notes.add")!.effects.storage = ["read", "write"];
  files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
});

/** A Host on a temporary Home whose catalog holds the personal space, which can be closed and opened again over the same Home. */
async function personalSpaceHost(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "personal-settings-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  let databasePath: string;
  try { databasePath = (await catalog.ensurePersonalSpace(LOCAL_PERSON_ACTOR_ID)).database_path; } finally { catalog.close(); }
  const reference = molisWorkHostProjectReference({ databasePath, projectId: PERSONAL_SPACE_PROJECT_ID });
  const open = async () => {
    const opened = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    opened.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
    await opened.withProject(reference, () => undefined);
    return opened;
  };
  let host = await open();
  t.after(async () => { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } });
  const caller = person(PERSONAL_SPACE_PROJECT_ID);
  return { home,
    get host() { return host; },
    async install(bundle: PluginPackageBundle) {
      const client = host.actionClient(reference);
      const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
      await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true, pin_label: "Test publisher" });
    },
    list: async () => ((await host.actionClient(reference).invoke(caller, ref(pluginInstallActions.installed), {})) as { plugins: ProjectPluginInstalledView[] }).plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID),
    async reopen() { await host.close(); host = await open(); },
  };
}

test("RAC-2601 the personal space's installed list says why a package is not running: none while it runs, and the reason once its kept package is gone", mac, async t => {
  const h = await personalSpaceHost(t);
  await h.install(signedPackage(newPublisher()));
  const before = await h.list();
  assert.deepEqual([before?.state, before?.recovery_error], ["running", null]);
  await h.host.close();
  dropKeptPackage(h.home, PACKAGE_PLUGIN_ID);
  await h.reopen();
  const after = await h.list();
  assert.ok(after, "it is still listed");
  assert.equal(after.install_id, before?.install_id, "the same installation, not a new one");
  assert.notEqual(after.state, "running", "it did not start without its package");
  assert.equal(after.recovery_error, "plugin.package_missing", "the list carries a code, not the Host's sentence (#1999), and says a missing package apart from an invalid one (BL-915)");
});

/** The settings door of one partition, as the 插件 page calls it. */
function partitionDoor(home: TestHome, projectId: string) {
  const base = `/projects/${encodeURIComponent(projectId)}/api/plugin-trust`;
  const list = async () => (await home.web.get<{ plugins: ProjectPluginInstalledView[] }>(base + "/overview")).plugins.find(item => item.plugin_id === PACKAGE_PLUGIN_ID);
  return { base, list,
    async install(bundle: PluginPackageBundle) {
      const { preview_id } = await home.web.post<{ preview_id: string }>(base + "/install/preview", { bundle });
      await home.web.post(base + "/install/confirm", { preview_id, consent: true, pin_label: "Test publisher" });
    },
    disable: () => home.web.post<{ plugin_id: string; state: string }>(base + "/installed/disable", { plugin_id: PACKAGE_PLUGIN_ID }),
    async enable() {
      const row = await list();
      assert.ok(row, "the row the page switches on");
      return home.web.post<{ plugin_id: string; state: string }>(base + "/installed/enable", { plugin_id: PACKAGE_PLUGIN_ID, expected_installation: projectInstallation(row) });
    },
    async uninstall(keepData: boolean) {
      const target = (await list())?.uninstall_target;
      assert.ok(target, "the row names the installation an uninstall takes off (BL-915)");
      return home.web.post<{ plugin_id: string; state: string }>(base + "/installed/uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: keepData, target });
    },
  };
}

const callerIn = (projectId: string): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId, permissions: [] });

/** A personal-space package whose publisher the person has taken back, with nothing read in between: the personal space's own list is the first to look. */
async function revokedPersonalPackage(t: TestContext) {
  const home = await openTestHome(t);
  const personal = await home.withCatalog({ homeDirectory: home.home }, (catalog: MolisWorkProjectCatalog) => catalog.ensurePersonalSpace(LOCAL_PERSON_ACTOR_ID));
  const client = home.host.actionClient(molisWorkHostProjectReference({ databasePath: personal.database_path, projectId: PERSONAL_SPACE_PROJECT_ID }));
  const door = partitionDoor(home, PERSONAL_SPACE_PROJECT_ID);
  await door.install(signedPackage(newPublisher()));
  const offered = async () => (await operationsOf(client, callerIn(PERSONAL_SPACE_PROJECT_ID))).length;
  assert.equal((await door.list())?.state, "running");
  assert.ok(await offered() > 0);
  await home.web.post("/api/settings/plugin-publishers/revoke", { key_id: new HomeConsentLedger(home.home).publishers()[0]!.key_id });
  return { home, door, offered };
}

test("RAC-2602 the personal space's installed list is read after the publishers the person took back are reconciled: the package is switched off before it is listed, without another list being read", mac, async t => {
  const { door, offered } = await revokedPersonalPackage(t);
  const row = await door.list();
  assert.equal(row?.state, "disabled");
  assert.equal(row?.recovery_error, "plugin.publisher_revoked", "the reason the list gives is the publisher's code, which the page draws as its own sentence for a revoked publisher (RAC-2606)");
  assert.equal(await offered(), 0, "the personal space is not offered its actions");
});

test("RAC-2602 a personal-space package of a publisher the person took back cannot be switched on: the answer is plugin.publisher_revoked, not an internal error, and it stays off with no actions offered", mac, async t => {
  const { door, offered } = await revokedPersonalPackage(t);
  await door.list();
  await assert.rejects(door.enable(), (error: { status?: number; code?: string }) => error.code === "plugin.publisher_revoked" && error.status !== 500);
  assert.equal((await door.list())?.state, "disabled");
  assert.equal(await offered(), 0, "nothing of it was started");
});

test("RAC-2602 a personal-space package of a publisher the person took back can still be taken off, its data kept or not, and nothing of it is offered or started on the way", mac, async t => {
  const { door, offered } = await revokedPersonalPackage(t);
  const removed = await door.uninstall(true);
  assert.deepEqual([removed.plugin_id, removed.state], [PACKAGE_PLUGIN_ID, "uninstalled"]);
  assert.equal(await door.list(), undefined);
  assert.equal(await offered(), 0);
});

test("RAC-2605 a package installed in a partition is switched off and on and taken off through that partition's settings door: the partition loses and regains its actions, another project never has them, the Host settings door cannot do it, and removing the data removes it", mac, async t => {
  const home = await openTestHome(t);
  const one = await home.createProject("一"), two = await home.createProject("二");
  const clientOf = (project: typeof one) => home.host.actionClient(project.reference);
  const offered = async (project: typeof one) => (await operationsOf(clientOf(project), callerIn(project.project_id))).length;
  const door = partitionDoor(home, one.project_id), bundle = notesPackage();
  const run = async (localId: string, input: unknown) => operate(clientOf(one), callerIn(one.project_id), await operationsOf(clientOf(one), callerIn(one.project_id)), localId, input);
  await door.install(bundle);
  await run("notes.add", { text: "kept for the uninstall" });
  assert.equal(await offered(two), 0, "a package installed in one partition is not offered in another");

  // The Host settings door does not reach a partition's package (RAC-2604): nothing answers, and it keeps running.
  const answered = await fetch(home.origin + "/api/settings/plugin-permissions/disable", { method: "POST",
    headers: { origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken }, body: JSON.stringify({ plugin_id: PACKAGE_PLUGIN_ID }) });
  assert.equal(answered.status, 400, await answered.clone().text());
  assert.equal(((await answered.json()) as { code?: string }).code, undefined, "no action answered it");
  assert.equal((await door.list())?.state, "running");

  const off = await door.disable();
  assert.deepEqual([off.plugin_id, off.state], [PACKAGE_PLUGIN_ID, "disabled"]);
  assert.equal(await offered(one), 0, "the partition is not offered the actions of a stopped package");
  const on = await door.enable();
  assert.equal(on.state, "running");
  assert.ok(await offered(one) > 0, "and they are back");
  assert.equal(await offered(two), 0, "and still not in the other project");

  // Its private data lives in the partition (batch 109-3), so it is read back the way the plugin reads it: an uninstall that keeps the data hands
  // it to the next install, and one that removes it leaves the next install empty.
  const notes = async () => ((await run("notes.list", {})) as { text: string }[]).map(note => note.text);
  assert.equal((await door.uninstall(true)).state, "uninstalled");
  await door.install(bundle);
  assert.deepEqual(await notes(), ["kept for the uninstall"], "kept data is read by the next install");
  const gone = await door.uninstall(false);
  assert.equal(gone.state, "uninstalled");
  assert.equal(await door.list(), undefined);
  for (const project of [one, two]) assert.equal(await offered(project), 0);
  await door.install(bundle);
  assert.deepEqual(await notes(), [], "its private data is gone");
});

test("RAC-2608 S-94 the Host settings door lists 「个人空间里的插件」 as only what belongs to the personal space: the Home's own surfaces, the personal partition's members and a personal Skill pack, never a package installed only in another project", mac, async t => {
  const home = await openTestHome(t);
  const one = await home.createProject("一");
  // A package only in project one, one in the personal space, and a personal Skill pack confirmed from project one (a member of every partition).
  await partitionDoor(home, one.project_id).install(signedPackage(newPublisher()));
  await partitionDoor(home, PERSONAL_SPACE_PROJECT_ID).install(signedPackage(newPublisher(), undefined, { pluginId: SECOND_PLUGIN_ID }));
  await partitionDoor(home, one.project_id).install(signedContentPackage(newPublisher(), { scope: "home" }));
  const listed = (await home.web.post<{ plugins: PluginInstalledView[] }>("/api/settings/plugin-permissions/list", {})).plugins.map(item => item.plugin_id);
  assert.equal(listed.includes(PACKAGE_PLUGIN_ID), false, "a package installed only in project one is that project's, not the personal space's");
  assert.equal(listed.includes(SECOND_PLUGIN_ID), true, "a package in the personal partition is listed");
  assert.equal(listed.includes(CONTENT_PLUGIN_ID), true, "a personal Skill pack is listed wherever it was confirmed");
  assert.equal(listed.includes("system.shelf"), true, "the Home's own surfaces are listed");
  // A built-in runs in each partition: its row in the Home's one install table is listed only while it is a member of the personal space.
  const members = await home.withCatalog({ homeDirectory: home.home }, (catalog: MolisWorkProjectCatalog) => catalog.projectPluginMembership(PERSONAL_SPACE_PROJECT_ID).plugins);
  for (const pluginId of listed.filter(id => id.startsWith("io.molis.work."))) assert.ok(members.includes(pluginId), `${pluginId} is listed only as a member of the personal space`);
});

test("RAC-2607 a project's installed list says why a signed package of the project is not running, and null for one that is", mac, async t => {
  const h = await fixture(t);
  await h.install(signedPackage(newPublisher()));
  await h.install(signedPackage(newPublisher(), undefined, { pluginId: SECOND_PLUGIN_ID }));
  const list = async () => ((await h.projectClient().invoke(person(), ref(pluginInstallActions.installed), {})) as { plugins: PluginInstalledView[] }).plugins;
  const running = (await list()).filter(item => item.plugin_id === PACKAGE_PLUGIN_ID || item.plugin_id === SECOND_PLUGIN_ID);
  assert.deepEqual(running.map(item => item.recovery_error), [null, null], "running ones have none");
  await h.host.close();
  dropKeptPackage(h.home, PACKAGE_PLUGIN_ID);
  await h.reopen();
  const after = await list();
  const lost = after.find(item => item.plugin_id === PACKAGE_PLUGIN_ID), kept = after.find(item => item.plugin_id === SECOND_PLUGIN_ID);
  assert.equal(lost?.recovery_error, "plugin.package_missing");
  assert.equal(kept?.recovery_error, null);
});

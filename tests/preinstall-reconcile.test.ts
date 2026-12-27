// 129-6 ②: the release's preinstalled packages enter the install table like any other package, worked out from the list and the rows alone.
import { toldNow } from "./fixtures/told-now.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declaresOnly } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginManifestDigest, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { installedPluginDeclaration, installedPluginDeclarations, homeInstallationDirectory } from "../apps/local-host/dist/effective-plugin-manifests.js";
import { perPartitionPlugins } from "../apps/local-host/dist/partition-plugin-host.js";
import { DIFF_PLUGIN_ID } from "@molis-ai/molis-work-plugin-diff";
import { prepareMemoryHome } from "../apps/local-host/dist/memory/memory-plugin-scene.js";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_STORE_NAME, AssistantStore, ensurePreinstalled, HomeConsentLedger, existingPartitionPluginHost, openHomePluginStore, pagePluginDirectory, pluginPackageText, pluginInstallActions, pluginInstallRecords, PREINSTALLED_LIST, preinstallPlan } from "@molis-ai/molis-work-app-local-host/testing";

installHostUiText();

const A = "1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a01", B = "1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a02", C = "1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a03";
const manifest = (plugin_uuid: string, name = "Listed"): PluginManifest => ({ plugin_uuid, name, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } });
const entry = (plugin_uuid: string, digest: string, name?: string) => ({ plugin_uuid, package_digest: digest.repeat(64), manifest: manifest(plugin_uuid, name),
  manifest_digest: pluginManifestDigest(manifest(plugin_uuid, name)) });
// A row a release's list installed (`package_source: "release"`), unless `extra` says otherwise.
const row = (plugin_id: string, extra: Partial<PluginInstanceRecord> = {}): PluginInstanceRecord => ({
  install_id: plugin_id, installation_generation: "g", plugin_id, publisher_id: "", manifest_digest: pluginManifestDigest(manifest(plugin_id)), deployment: "local",
  selected_entrypoint: "./index.mjs", grants: [], execution: "sandbox", state: "installed", recovery_count: 0, last_error_code: null,
  installed_at: "2026-12-18T00:00:00.000Z", updated_at: "2026-12-18T00:00:00.000Z", uninstalled_at: null, retain_private_data: true, package_source: "release", ...extra,
});
const kinds = (steps: ReturnType<typeof preinstallPlan>) => steps.map(step => [step.kind, "entry" in step ? step.entry.plugin_uuid : step.record.plugin_id]);

test("129-6 a first launch installs every listed package", () => {
  assert.deepEqual(kinds(preinstallPlan([entry(A, "a"), entry(B, "b")], [])), [["install", A], ["install", B]]);
});

test("129-6 a row already running the listed package is left as it is; other content of a listed UUID is replaced in place", () => {
  const list = [entry(A, "a"), entry(B, "b"), entry(C, "c", "Renamed")];
  // The same package digest with another Manifest is other content too.
  const rows = [row(A, { package_digest: "a".repeat(64) }), row(B, { package_digest: "0".repeat(64) }), row(C, { package_digest: "c".repeat(64) })];
  assert.deepEqual(kinds(preinstallPlan(list, rows)), [["same", A], ["replace", B], ["replace", C]]);
});

test("129-6 a preinstalled package the release no longer lists is withdrawn; a Home's own packages, even missing, and uninstalled rows are not", () => {
  const rows = [row(A, { package_digest: "a".repeat(64) }), row(B, { package_digest: "b".repeat(64), package_source: undefined }), row(C, { package_digest: "c".repeat(64), state: "uninstalled" }),
    row("1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a04", { package_source: undefined }), row("1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a05", { install_id: "other", package_digest: "e".repeat(64) })];
  assert.deepEqual(kinds(preinstallPlan([], rows)), [["withdrawn", A]],
    "B is a package the Home keeps (whether or not its folder is still there), C was uninstalled, the fourth has no package and the fifth is not an installation of its UUID");
});

// The Home as a Host opens it: the release's list reconciled into the install table once per launch, before any partition opens.
const listed = PREINSTALLED_LIST;
const homeRows = (home: string) => pluginInstallRecords(existingPartitionPluginHost(home)!.installDb()).list();
const declared = (manifest: PluginManifest) => manifest.permissions.map(item => item.permission).sort();

test("129-6 a failed preinstall ledger write retries on the next launch, never after a revocation", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "preinstall-ledger-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  prepareMemoryHome(home);
  const ledger = new HomeConsentLedger(home), record = ledger.record.bind(ledger);
  let attempts = 0;
  ledger.record = entry => {
    if (entry.plugin_id === DIFF_PLUGIN_ID) {
      attempts += 1;
      if (attempts === 1) throw new Error("Ledger unavailable on first install");
    }
    return record(entry);
  };
  const open = () => {
    const { db } = openHomePluginStore(home);
    try {
      ensurePreinstalled({ key: db, db, home, consents: ledger });
      const records = pluginInstallRecords(db);
      assert.deepEqual(records.list().map(row => row.plugin_id).sort(), listed.map(item => item.plugin_uuid).sort(), "other packages still install");
      return records.get(DIFF_PLUGIN_ID)!;
    } finally { db.close(); }
  };
  const first = open();
  assert.equal(attempts, 1);
  assert.ok(first.pending_preinstall_consents?.some(grant => grant.subject === "before<-system.materials:before"));
  assert.deepEqual(ledger.consents(DIFF_PLUGIN_ID), [], "an installation alone does not authorize the default");
  const next = open();
  assert.equal(next.installation_generation, first.installation_generation);
  assert.equal(next.pending_preinstall_consents, undefined, "the retry clears the pending grants");
  assert.equal(attempts, 2);
  const defaults = ledger.consents(DIFF_PLUGIN_ID);
  const before = defaults.find(row => row.subject === "before<-system.materials:before");
  assert.ok(before && before.granted_by === "host_build" && before.revoked_at === null);
  assert.ok(defaults.some(row => row.kind === "default_group" && row.revoked_at === null));
  const revoked = ledger.revoke(before.consent_id, new Date().toISOString());
  assert.ok(revoked?.revoked_at);
  open();
  assert.equal(attempts, 2, "a completed ledger write does not replay");
  assert.deepEqual(ledger.consents(DIFF_PLUGIN_ID).filter(row => row.subject === before.subject), [revoked]);
});

test("129-6 a Home's first launch installs every listed package with what it declares; a relaunch changes nothing", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "preinstall-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const first = new Map(homeRows(home).map(row => [row.plugin_id, row]));
  for (const entry of listed) {
    const row = first.get(entry.plugin_uuid);
    assert.deepEqual([row?.package_digest, row?.manifest_digest, row?.execution, row?.state], [entry.package_digest, pluginManifestDigest(entry.manifest), "sandbox", "installed"], entry.plugin_uuid);
    assert.deepEqual(row?.grants, declared(entry.manifest), entry.plugin_uuid);
  }
  await host.close();
  host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    assert.deepEqual(homeRows(home).map(row => [row.plugin_id, row.installation_generation, row.installed_at, row.updated_at]).sort(),
      [...first.values()].map(row => [row.plugin_id, row.installation_generation, row.installed_at, row.updated_at]).sort(), "the same release again writes nothing");
  } finally { await host.close(); }
});

test("129-6 an update moves an installation onto the new package in place; what the person uninstalled stays so; a package the release dropped is withdrawn and told once, and the others still run", { timeout: 180_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "preinstall-update-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const [moved, removed] = listed.filter(entry => !entry.manifest.runtime?.scope);
  const withdrawnId = "7d5c1a8e-2b4f-4c6d-9e0a-1f3b5c7d9e21";
  const store = openHomePluginStore(home), rows = new SqlitePluginRuntimeRepository(store.db);
  try {
    // An older release's package of `moved`, holding less than the new one declares; `removed`, uninstalled by the person; and a plugin an
    // older release preinstalled that this one does not list (its Manifest kept in the install table's archive, as any install keeps it).
    rows.save({ ...rows.get(moved!.plugin_uuid)!, package_digest: "0".repeat(64), grants: [] });
    rows.save({ ...rows.get(removed!.plugin_uuid)!, state: "uninstalled", uninstalled_at: "2026-12-18T00:00:00.000Z" });
    const { name_text: _words, ...movedManifest } = moved!.manifest;
    const dropped = { ...movedManifest, plugin_uuid: withdrawnId, name: "Dropped plugin", ui: { contributions: [] } } as PluginManifest;
    rows.save({ ...rows.get(moved!.plugin_uuid)!, install_id: withdrawnId, plugin_id: withdrawnId, package_digest: "e".repeat(64), manifest_digest: pluginManifestDigest(dropped) }, dropped);
  } finally { store.db.close(); }
  const before = (() => { const again = openHomePluginStore(home); try { return new SqlitePluginRuntimeRepository(again.db).get(moved!.plugin_uuid)!; } finally { again.db.close(); } })();

  // Every installation is a member everywhere (no project catalog), so the personal space's plugin list shows the withdrawn one.
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, membersWithoutCatalog: "every shipped plugin" });
  try {
    const now = new Map(homeRows(home).map(row => [row.plugin_id, row]));
    const after = now.get(moved!.plugin_uuid)!;
    assert.deepEqual([after.install_id, after.installation_generation, after.installed_at, after.state], [before.install_id, before.installation_generation, before.installed_at, before.state],
      "the same installation, so its data stays attached");
    assert.deepEqual([after.package_digest, after.grants], [moved!.package_digest, declared(moved!.manifest)], "it runs the new package and holds what it declares");
    assert.equal(now.get(removed!.plugin_uuid)?.state, "uninstalled", "an update does not bring back what the person uninstalled");
    const removedId = removed!.plugin_uuid;
    assert.equal(installedPluginDeclaration(home, removedId), undefined, "the current release cannot supply a missing installation");
    assert.equal(installedPluginDeclarations(home).some(entry => entry.plugin_id === removedId), false);
    assert.equal(pagePluginDirectory(home).some(entry => entry.plugin_id === removedId), false);
    assert.equal(pluginPackageText(removed!.manifest, home), null);
    assert.equal(homeInstallationDirectory(home).get(removedId)?.confirmedGrants, undefined);
    assert.equal(homeInstallationDirectory(home).get(withdrawnId)?.confirmedGrants, undefined);
    assert.deepEqual([now.get(withdrawnId)?.state, now.get(withdrawnId)?.package_digest], ["installed", "e".repeat(64)], "a withdrawn row and its data stay until uninstalled");
    const partitioned = existingPartitionPluginHost(home)!.plugins();
    assert.ok(!partitioned.includes(withdrawnId) && !partitioned.includes(removed!.plugin_uuid), "neither runs");
    assert.ok(listed.filter(entry => entry !== removed && !declaresOnly(entry.manifest)).every(entry => partitioned.includes(entry.plugin_uuid)), "every other listed plugin runs in each partition");
    const notices = () => { const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME); try { return toldNow(new AssistantStore(db).notices).filter(notice => notice.channel_id === "upkeep"); } finally { db.close(); } };
    assert.deepEqual(notices().map(notice => ["key" in notice.text && notice.text.args, notice.settings_path]), [[[{ name: "plugin", kind: "text", text: "Dropped plugin" }], "/projects/personal/settings/plugins"]]);
    const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
      permissions: [...pluginInstallActions.homeInstalled.action.permissions] };
    const listedViews = await host.homeActionClient().invoke(caller, pluginInstallActions.homeInstalled, {}) as { plugins: Array<{ plugin_id: string; recovery_error: string | null }> };
    assert.equal(listedViews.plugins.find(view => view.plugin_id === withdrawnId)?.recovery_error, "plugin.package_withdrawn", "the settings row says it is no longer included");
  } finally { await host.close(); }
  // The same release again: nothing to tell.
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  try { assert.equal(toldNow(new AssistantStore(db).notices).filter(notice => notice.channel_id === "upkeep").length, 1); } finally { db.close(); }
});

test("129-6 ⑤a a preinstalled plugin off or quarantined in the Home follows the one rule: no partition entry, as a person's package has none, and reconciling leaves its state", { timeout: 180_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "preinstall-held-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const [off, quarantined] = listed.filter(entry => !entry.manifest.runtime?.scope && !declaresOnly(entry.manifest));
  const held = [off!.plugin_uuid, quarantined!.plugin_uuid];
  const store = openHomePluginStore(home), rows = new SqlitePluginRuntimeRepository(store.db);
  try {
    rows.save({ ...rows.get(off!.plugin_uuid)!, state: "disabled" });
    rows.save({ ...rows.get(quarantined!.plugin_uuid)!, state: "quarantined" });
  } finally { store.db.close(); }
  assert.deepEqual(held.filter(id => perPartitionPlugins(home).has(id)), [], "read from the install rows while no Host runs");
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, membersWithoutCatalog: "every shipped plugin" });
  try {
    const partitioned = existingPartitionPluginHost(home)!.plugins();
    // P8 (129-6 ⑤a): the installed-package host of each partition that has it brings it back off, where it is enabled, restarted or released.
    assert.deepEqual(held.filter(id => partitioned.includes(id)), [], "neither has an entry, the same as a person's package off or quarantined");
    assert.ok(listed.filter(entry => !held.includes(entry.plugin_uuid) && !declaresOnly(entry.manifest)).every(entry => partitioned.includes(entry.plugin_uuid)), "the others keep theirs");
    assert.deepEqual(held.map(id => homeRows(home).find(row => row.plugin_id === id)?.state), ["disabled", "quarantined"], "reconciling leaves the person's state");
  } finally { await host.close(); }
});

import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { type TestContext } from "node:test";
import { defineArtifactPreviewAction, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { pluginManifestDigest, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { readRestoredAssets, registerHostCode, restoreWorkAssets } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, artifactActionProvider, artifactLinkKinds, artifactProducerSources, artifactTypeDeclarations, bindProjectArtifacts, createPluginPlatform, declarationOwnersFor, declaredArtifactTypes, heldInstalls, pluginHeldElsewhere, installedArtifacts, openProjectVersionStores, restoreArtifactVersions, seedDemoBoard, seedSceneRules, withFunctionsService } from "@molis-ai/molis-work-app-local-host";
import { DECLARED_RULE_OPTIONS, declaredRule, declaredScene } from "./fixtures/declared-rules.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { openTestHome } from "./fixtures/test-home.js";
import { installDatabaseFor, installRecordsOf } from "./fixtures/plugin-installations.js";
import m_artifact_link_writers_assert from "node:assert/strict";
import m_artifact_link_writers_test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ArtifactsModule, artifactsActions, createArtifactActionHandlers, createArtifactsSchema, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, ARTIFACT_ACTIONS } from "@molis-ai/molis-work-module-artifacts";
import { createContextLedger as m_artifact_link_writers_createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { artifactLinkKinds as m_artifact_link_writers_artifactLinkKinds } from "@molis-ai/molis-work-app-local-host";
import { eventCursorOf, pinnedArtifact } from "./fixtures/artifacts.js";

// ac-artifacts A3 step 4 (slices/ac-artifacts.md §3.3, §3.5). RAC-415 the display registry follows the supervisors' installs;
// RAC-416 / S-81 a project's writes are judged by that project's own supervisors, by the Manifest of the installation in effect
// there; RAC-417 / S-82 a type id or link kind has one owner in the whole Home, worked out from the installation records on disk,
// and an install, a version change and an enable each ask.

const PRODUCER = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", OTHER = "ec816a07-64a6-4a90-a5d1-0df59fc85458";

/** An installed app Plugin of another publisher, declaring `types` and link `kinds`. `build` is a label that makes other content under the same UUID (there are no versions). */
function plugin(id: string, build: string, types: string[], kinds: string[] = []): PluginDefinition {
  const previews = types.map(type => defineArtifactPreviewAction(`${type}.preview`, "笔记", []));
  return { manifest: { plugin_uuid: id, name: build === "1.0.0" ? id : `${id} (${build})`, kind: "app",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, ui: { contributions: [], views: [] }, actions: previews,
    artifacts: { produces: types.map(type => ({ artifact_type_id: type, schema_version: 1, title: type, preview: { capability_id: `${type}.preview` } })), consumes: [],
      ...kinds.length ? { links: kinds.map(kind => ({ kind, role: "output" as const })) } : {} } },
  async start() { return { kind: "app", views: [], actions: previews.map(preview => ({ ...preview, async handle() { return { media_type: "text/plain", text: "" }; } })) }; } } as PluginDefinition;
}
/** The entry a project's start list gives: the definition (its Manifest is persisted in `plugin_runtime_installs.manifest_json`). */
const entry = (definition: PluginDefinition) => ({ definition });

/** A project of a Home with the real platform, and version stores that ask it before they write. */
function project(t: TestContext, home: string, existing?: { file: string; projectId: string }) {
  const projectId = existing?.projectId ?? DEMO_PROJECT_ID, file = existing?.file ?? join(mkdtempSync(join(home, "project-")), "project.db");
  if (!existing) seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, projectId), versions = openProjectVersionStores(store);
  const platform = createPluginPlatform({ actions, project_id: projectId, actor_id: "tester", db: store.db, journal: store, ...versions, ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), home: testPluginPlatformHome(home, () => null) });
  const rig = { platform, store, versions, projectId, file, runtime: platform.runtime, supervisor: platform.supervisor,
    write: (producerId: string, type: string, artifactId: string) => write(versions, projectId, producerId, type, artifactId),
    install: (definition: PluginDefinition) => platform.runtime.install({ definition, deployment: "local", grants: [] }),
    async close() {
      try { await platform.closeCoordination(); for (const instance of platform.runtime.list()) if (instance.state === "running") await platform.runtime.stop(instance.install_id); }
      finally { store.close(); }
    } };
  const closers = closeBeforeRemoval.get(t);
  if (closers) closers.push(() => rig.close());
  else t.after(() => rig.close());
  return rig;
}
const write = (versions: ReturnType<typeof openProjectVersionStores>, projectId: string, producerId: string, type: string, artifactId: string) => versions.artifacts.commands.registerVersion({
  project_id: projectId, actor_id: "web-user", artifact_id: artifactId, version: 1, artifact_type_id: type, schema_version: 1,
  producer: { plugin_id: producerId, binding_signature: "sig" }, content: { kind: "inline", payload: { title: "笔记" } },
  origin: { kind: "pinned", subject: { kind: "item", id: artifactId }, revision: "1" }, title: "笔记", media_type: "application/json" });
/** A version as a bundle records it. */
const restored = (projectId: string, producerId: string, type: string, artifactId: string) => ({
  artifact_id: artifactId, version: 1, artifact_type_id: type, schema_version: 1,
  producer: { plugin_id: producerId, binding_signature: "sig" }, content: { kind: "inline" as const, payload: { title: "笔记", for: projectId } },
  origin: { kind: "pinned" as const, subject: { kind: "item", id: artifactId }, revision: "1" }, title: "笔记", media_type: "application/json" });
/** Every product source file under `directory` (tests, builds and dependencies left out). */
function productSources(directory: string, found: string[] = []): string[] {
  for (const name of readdirSync(directory)) {
    if (name === "node_modules" || name === "dist" || name === "tests" || name === ".git") continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) productSources(path, found);
    else if (/\.(ts|tsx|mts)$/u.test(name)) found.push(path);
  }
  return found;
}
/**
 * The projects of a test's bare Homes close before those Homes' folders go: a closing project stops its plugins and saves their records in the
 * install store beside its library, which a removed folder no longer takes. Hooks run in the order they were added, and a Home comes first.
 */
const closeBeforeRemoval = new WeakMap<TestContext, (() => Promise<void>)[]>();
const bareHome = (t: TestContext) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-artifact-declarations-")));
  let closers = closeBeforeRemoval.get(t);
  if (!closers) closeBeforeRemoval.set(t, closers = []);
  const projects = closers;
  t.after(async () => {
    for (const close of projects.splice(0).reverse()) await close();
    rmSync(home, { recursive: true, force: true });
  });
  return home;
};
const types = () => declaredArtifactTypes().map(type => type.artifact_type_id);
const refusal = { code: "plugin.definition_conflict" };
const undeclared = { code: "artifacts.artifact.type_undeclared" };
const twoProjects = async (t: TestContext) => {
  const testHome = await openTestHome(t), [a, b] = [await testHome.createProject("项目 A"), await testHome.createProject("项目 B")];
  return { home: testHome.home, withCatalog: testHome.host.configurePersonalPlanning(testHome.home, withMolisWorkProjectCatalog), pa: project(t, testHome.home, { file: a.database_path, projectId: a.project_id }), pb: project(t, testHome.home, { file: b.database_path, projectId: b.project_id }) };
};

/** The production restore creates its catalog identity; every later call opens a new, unsupervised target connection. */
async function restoreTarget(t: TestContext) {
  const home = bareHome(t);
  const bundle = { format: "molis-work-assets", version: 1, source_project_id: "historical-source", title: "恢复", sections: [], artifacts: [], dependencies: [], notes: [] };
  const created = await restoreWorkAssets(bundle, home);
  const target = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.getProject(created.project_id));
  const p = project(t, home, { file: target.database_path, projectId: target.project_id });
  const asset = (producer: string, type: string, id: string) => ({ ...restored(p.projectId, producer, type, id), supersedes_version: null, owner_actor_id: "web-user", availability: "available" as const, lifecycle_state: "active" as const });
  const state = () => {
    const reopened = new LocalProjectDatabase(target.database_path, { existingOnly: true });
    try { return { artifacts: openProjectVersionStores(reopened).artifacts.query.listArtifacts(p.projectId), cursor: reopened.eventCursor(p.projectId) }; }
    finally { reopened.close(); }
  };
  return { home, bundle, p, asset, state };
}

test("D0002-01 S-81 a work-assets bundle cannot authorize team sharing, before a Home or recovery record is created", async t => {
  const parent = bareHome(t), home = join(parent, "refused-team-restore");
  const asset = { ...restored("source", OTHER, "example.note", "team-forgery"), owner_actor_id: "forged-owner", scope: "team_project",
    team_share_authorized: true, actor_id: "forged-actor", availability: "available", lifecycle_state: "active", supersedes_version: null };
  const bundle = { format: "molis-work-assets", version: 1, source_project_id: "source", title: "恢复", sections: [], artifacts: [asset], dependencies: [], notes: [] };
  await assert.rejects(() => restoreWorkAssets(bundle, home), { code: "actions.forbidden" });
  assert.ok(!readdirSync(parent).includes("refused-team-restore"), "a forged team scope creates neither catalog nor recovery identity");
});

test("D0002-02 S-81 restore records the Host actor and keeps the bundle owner only as untrusted source metadata", async t => {
  const r = await restoreTarget(t), asset = { ...r.asset(OTHER, "example.note", "source-owner"), owner_actor_id: "forged-owner",
    metadata: { note: "original", restore_source_owner_actor_id: "forged-provenance" }, lifecycle_state: "archived" };
  await restoreWorkAssets({ ...r.bundle, artifacts: [asset] }, r.home);
  const record = r.state().artifacts[0]!;
  assert.equal(record.created_by, "continuity:local-restore");
  assert.equal(record.archived_by, "continuity:local-restore");
  assert.equal(record.owner_actor_id, LOCAL_PERSON_ACTOR_ID);
  assert.equal(record.metadata.restore_source_owner_actor_id, "forged-owner");
  assert.equal(record.metadata.note, "original");
  assert.equal((await restoreWorkAssets({ ...r.bundle, artifacts: [asset] }, r.home)).restored, 1, "same source replays without changing the restored version");
});

test("D0002-03 S-81 the internal restore also rejects a team scope without changing an existing project's versions or journal", async t => {
  const r = await restoreTarget(t), asset = r.asset(OTHER, "example.note", "kept");
  restoreArtifactVersions(r.p.store, r.p.projectId, [asset]);
  const before = r.state();
  assert.throws(() => restoreArtifactVersions(r.p.store, r.p.projectId, [asset, { ...asset, artifact_id: "team-forgery", scope: "team_project" }]), { code: "actions.forbidden" });
  assert.deepEqual(r.state(), before, "a rejected bundle changes neither versions nor the event cursor");
  assert.equal(restoreArtifactVersions(r.p.store, r.p.projectId, [asset])[0]!.replayed, true);
});

for (const disabled of [false, true]) test(`RAC-416-R1 S-81 production restore checks the exact persisted ${disabled ? "disabled" : "installed"} release and rolls back the whole bundle`, async t => {
  const r = await restoreTarget(t), definition = plugin(PRODUCER, "1.0.0", ["example.note"]);
  let starts = 0;
  const start = definition.start;
  definition.start = async context => { starts += 1; return start(context); };
  const install = r.p.install(definition).install;
  if (disabled) { await r.p.runtime.start(install.install_id); await r.p.runtime.stop(install.install_id); }
  const startsBeforeRestore = starts;
  assert.equal(r.p.runtime.get(install.install_id)?.state, disabled ? "disabled" : "installed");
  const before = r.state();
  const historical = r.asset(OTHER, "example.old", "first-in-transaction"), forbidden = r.asset(PRODUCER, "example.secret", "forbidden");
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [historical, forbidden] }, r.home),
    { ...undeclared, message: /没有在 artifacts\.produces 声明 example\.secret@1/ });
  assert.deepEqual(r.state(), before, "new connection observes zero new versions or business events after the refusal");
  assert.equal(starts, startsBeforeRestore, "persisted declarations suffice without activating any plugin");
  // RAC-416-R2: restoring declared fixed history is not an ordinary plugin write, including for a disabled producer.
  const allowed = r.asset(PRODUCER, "example.note", "declared-history");
  assert.equal((await restoreWorkAssets({ ...r.bundle, artifacts: [allowed] }, r.home)).restored, 1);
  assert.equal(starts, startsBeforeRestore);
  assert.equal(r.p.runtime.get(install.install_id)?.state, disabled ? "disabled" : "installed", "restore never enables the target producer");
});

test("RAC-416-R2 S-81 production restore preserves genuinely uninstalled history and warnings, replays without writes and keeps ordinary writes refused", async t => {
  const r = await restoreTarget(t), asset = r.asset(OTHER, "example.old", "history");
  const result = await restoreWorkAssets({ ...r.bundle, artifacts: [asset] }, r.home);
  assert.equal(result.restored, 1);
  assert.ok(result.warnings.some(warning => warning.includes(OTHER)));
  const read = await readRestoredAssets(r.home, r.bundle.source_project_id);
  assert.equal(read.artifacts[0]?.producer_plugin_id, OTHER);
  assert.equal(read.artifacts[0]?.artifact_type_id, "example.old");
  assert.deepEqual(read.artifacts[0]?.payload, asset.content.payload);
  const before = r.state();
  await restoreWorkAssets({ ...r.bundle, artifacts: [asset] }, r.home);
  assert.deepEqual(r.state(), before, "replay appends no version or event");
  assert.throws(() => r.p.write(OTHER, "example.old", "ordinary-after-restore"), undeclared);
  const changed = { ...asset, content: { kind: "inline", payload: { changed: true } } };
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [changed] }, r.home), /内容|版本|摘要/);
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [r.asset(OTHER, "example.old", "outside")] }, r.home), { code: "actions.input_invalid" });
  assert.deepEqual(r.state(), before);
});

test("RAC-416-R2 S-81 production restore refuses a missing exact release and an unreadable installation table without writes", async t => {
  const r = await restoreTarget(t), definition = plugin(PRODUCER, "1.0.0", ["example.note"]);
  const install = r.p.install(definition).install;
  // Simulate a persisted install whose stored manifest_json was wiped (unreadable declaration).
  installDatabaseFor(r.p.store.db).prepare("UPDATE plugin_runtime_installs SET manifest_json = NULL WHERE install_id = ?").run(install.install_id);
  const before = r.state(), asset = r.asset(PRODUCER, "example.note", "unreadable-release");
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [asset] }, r.home), { ...undeclared, message: /Manifest|查不到/ });
  assert.deepEqual(r.state(), before);
  // Corrupt a row in the Home's install table; the restore's new connection must observe the refusal without writing.
  installDatabaseFor(r.p.store.db).prepare("INSERT INTO plugin_runtime_installs (install_id, record_json) VALUES (?, ?)").run("corrupt-install", "{not-json");
  try {
    await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [r.asset(OTHER, "example.old", "unreadable-installs")] }, r.home),
      { ...undeclared, message: /查不到/ });
    assert.deepEqual(r.state(), before);
  } finally { installDatabaseFor(r.p.store.db).prepare("DELETE FROM plugin_runtime_installs WHERE install_id = ?").run("corrupt-install"); }
});

test("RAC-417-R1 S-82 a missing catalog project's library does not make ownership uncertain: the Home's install table answers, and the last cleanup releases the rule", async t => {
  const { home, pa, pb, withCatalog } = await twoProjects(t);
  await pa.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  await pb.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  const [ia, ib] = [pa.supervisor.installation(PRODUCER)!.install_id, pb.supervisor.installation(PRODUCER)!.install_id];
  assert.equal(ia, ib, "both projects run the Home's one installation (batch 109)");
  seedSceneRules(home, { provider_id: PRODUCER, plugin_id: PRODUCER, title: "笔记", kind: "plugin" }, [declaredScene("example.pick", declaredRule("restore_rule_hold"))], DECLARED_RULE_OPTIONS);
  const rule = () => withFunctionsService(home, service => service.getByKey("restore_rule_hold"), DECLARED_RULE_OPTIONS);
  const before = withFunctionsService(home, service => service.addSample(rule()!.id, { input: "安装时写下的用户样例" }), DECLARED_RULE_OPTIONS);
  const target = await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(pb.projectId));
  const missing = target.database_path + ".temporarily-unavailable";
  renameSync(target.database_path, missing);
  try {
    // Who holds a name is read from the Home's one install table (batch 109): a project's library keeps no installation, so its absence leaves
    // nothing unknown. A held name is refused for its holder, a free one installs.
    await t.test("RAC-417-R1 missing library: the Home's install table still names the holder, and a free name installs", async () => {
      assert.throws(() => pa.install(plugin(OTHER, "1.0.0", ["example.note"])), { ...refusal, message: /example\.note 已由 a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9 声明/ },
        "refused for its holder, not because a project's library cannot be read");
      const free = pa.install(plugin("22a85294-0c61-47b2-a975-3c0dabef966a", "1.0.0", ["example.sheet"])).install;
      await pa.runtime.uninstall(free.install_id, { retain_private_data: false });
    });
    await t.test("RAC-417-R1 missing library: a disable and a retaining uninstall keep the rule and sample, and the last cleanup releases them", async () => {
      pa.supervisor.revoke(PRODUCER);
      assert.deepEqual(rule(), before, "a project's disable keeps the exact rule, declarer and sample");
      await pa.runtime.uninstall(ia, { retain_private_data: true });
      assert.deepEqual(rule(), before, "retained data continues to hold its rule");
      pa.runtime.install({ definition: plugin(PRODUCER, "1.0.0", ["example.note"]), deployment: "local", grants: [], });
      await pa.runtime.uninstall(ia, { retain_private_data: false });
      assert.equal(rule(), null, "the Home's last uninstall without its data releases the rule: B's missing library holds nothing back, so nothing is left orphaned");
    });
  } finally { renameSync(missing, target.database_path); }
  assert.equal(pluginHeldElsewhere(home, PRODUCER, null), false, "uninstalled from the Home, it holds its names in no project");
  assert.doesNotThrow(() => pa.install(plugin(OTHER, "1.0.0", ["example.note"])), "the released type can be claimed");
});

test("RAC-415 the registry follows an installed Plugin's Manifest through enable, disable, upgrade and uninstall", async t => {
  const p = project(t, bareHome(t));
  assert.equal(types().includes("example.note"), false);
  const report = await p.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"], ["example.note.ref"]))]);
  assert.deepEqual(report.failed, []);
  assert.equal(types().includes("example.note"), true, "installed and in effect: its type is declared");
  assert.equal(artifactTypeDeclarations().get("example.note")?.plugin_id, PRODUCER);
  assert.equal(artifactLinkKinds().get("example.note.ref")?.plugin_id, PRODUCER, "its link kind is read from its Manifest");

  p.supervisor.revoke(PRODUCER);
  assert.equal(types().includes("example.note"), false, "disabled: nothing it declares is read");
  assert.equal(artifactLinkKinds().has("example.note.ref"), false);
  await p.supervisor.enable(PRODUCER);
  assert.equal(types().includes("example.note"), true, "enabled again");

  await p.platform.upgrade(PRODUCER, plugin(PRODUCER, "2.0.0", ["example.note", "example.sheet"]));
  assert.equal(types().includes("example.sheet"), true, "upgraded: the new Manifest is the one read");
  assert.equal(artifactLinkKinds().has("example.note.ref"), false, "...and a kind the new Manifest dropped is gone");

  await p.runtime.uninstall(p.supervisor.installation(PRODUCER)!.install_id, { retain_private_data: false });
  assert.equal(types().includes("example.note") || types().includes("example.sheet"), false, "uninstalled");
});

test("RAC-415 a built-in Plugin that is not in effect declares nothing, and Goals disabled leaves no link kinds", async t => {
  const p = project(t, bareHome(t));
  // Goals' declarations (its link kinds, its actions) with the pages and routes it serves left out, so a bare start redeems all it declares.
  // Its presentation goes too (batch 15): its overview opens a stage view, and with no views the Runtime rightly refuses that declaration.
  // Goals is the Host's own build, so the Host registers it as its own, as the Host starts it.
  const { presentation: _shown, databases: _databases, sync: _sync, ...declared } = structuredClone(goalsManifest);
  const manifest = { ...declared, ui: { locales: goalsManifest.ui.locales, contributions: [], views: [] }, routes: [] } as typeof goalsManifest;
  const report = await p.platform.start([entry(registerHostCode({ manifest, async start() { return { kind: "app", views: [], actions: (manifest.actions ?? []).map(action => ({ ...action, async handle() { return {}; } })) }; } } as PluginDefinition))]);
  assert.deepEqual(report.failed, []);
  assert.equal(artifactLinkKinds().has("goal.input"), true);
  p.supervisor.revoke(goalsManifest.plugin_uuid);
  assert.equal(artifactLinkKinds().size, 0, "Goals absent: no kinds");
  assert.equal(types().includes(pagesManifest.artifacts.produces[0]!.artifact_type_id), true, "a built-in this supervisor never held is read from the build");
});

test("RAC-415 a supervisor whose project closed no longer answers; any other failure of a view is not swallowed", () => {
  let open = true;
  const unwatch = installedArtifacts.watch({ alive: () => open, effectiveManifests: () => [], knownPluginIds: () => [] as string[] });
  const broken = installedArtifacts.watch({ alive: () => true, effectiveManifests: () => { throw new Error("the view broke"); }, knownPluginIds: () => [] });
  try {
    assert.throws(() => types(), /the view broke/, "a failure that is not a closed project is reported");
  } finally { broken(); }
  try {
    open = false;
    assert.equal(types().includes(pagesManifest.artifacts.produces[0]!.artifact_type_id), true, "the shipped types are still read once it has closed");
  } finally { unwatch(); }
});

test("RAC-416 S-81 a project's writes are judged by its own installation: undeclared, disabled, uninstalled, another content, another project", { timeout: 180_000 }, async t => {
  const { pa, pb } = await twoProjects(t);
  await pa.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  await pb.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  // One installation in the Home (batch 109): its row is shared, and each project's own disable is kept in that project.
  const homeRows = () => installRecordsOf(pa.store.db).list().filter(record => record.plugin_id === PRODUCER);
  assert.equal(homeRows().length, 1, "both projects run the Home's one installation");
  assert.doesNotThrow(() => pa.write(PRODUCER, "example.note", "declared"), "a declared type is written");
  assert.throws(() => pa.write(PRODUCER, "example.secret", "undeclared"), { ...undeclared, message: /没有在 artifacts\.produces 声明 example\.secret@1/ });

  const installed = homeRows();
  pa.supervisor.revoke(PRODUCER);
  assert.throws(() => pa.write(PRODUCER, "example.note", "disabled-in-a"), { ...undeclared, message: /已停用或已卸载/ }, "disabled in A though B has it enabled");
  assert.doesNotThrow(() => pb.write(PRODUCER, "example.note", "enabled-in-b"), "A's disable does not refuse B's writes");
  assert.deepEqual(homeRows(), installed, "a project's disable leaves the Home's installation row as it was");
  await pa.supervisor.enable(PRODUCER);
  assert.doesNotThrow(() => pa.write(PRODUCER, "example.note", "enabled-again"));
  pb.supervisor.revoke(PRODUCER);
  assert.throws(() => pb.write(PRODUCER, "example.note", "disabled-in-b"), { ...undeclared, message: /已停用或已卸载/ }, "disabled in B");
  assert.doesNotThrow(() => pa.write(PRODUCER, "example.note", "still-enabled-in-a"), "B's disable does not refuse A's writes");
  assert.deepEqual(homeRows(), installed, "B's disable leaves the Home's installation row as it was");
  await pb.supervisor.enable(PRODUCER);

  // A replacement is the Home's one installation's: B's upgrade moves the row, and A keeps judging by the Manifest it started with until it restarts.
  await pb.platform.upgrade(PRODUCER, plugin(PRODUCER, "2.0.0", ["example.note", "example.sheet"]));
  assert.equal(homeRows()[0]?.manifest_digest, pluginManifestDigest(plugin(PRODUCER, "2.0.0", ["example.note", "example.sheet"]).manifest), "the upgrade moves the Home's one installation");
  assert.doesNotThrow(() => pb.write(PRODUCER, "example.sheet", "v2-in-b"), "B runs v2, which declares the sheet");
  assert.throws(() => pa.write(PRODUCER, "example.sheet", "v2-in-a"), { ...undeclared, message: /没有在 artifacts\.produces 声明 example\.sheet@1/ }, "A still runs v1, judged by v1's Manifest");

  // An uninstall is the Home's one installation's as well: it is out of effect in every project.
  await pb.runtime.uninstall(pb.supervisor.installation(PRODUCER)!.install_id, { retain_private_data: false });
  assert.throws(() => pb.write(PRODUCER, "example.note", "uninstalled-in-b"), { ...undeclared, message: /已停用或已卸载/ }, "uninstalled");
  assert.throws(() => pa.write(PRODUCER, "example.note", "uninstalled-in-a"), { ...undeclared, message: /已停用或已卸载/ }, "uninstalled from the Home, so from A too");
  assert.ok(pa.versions.artifacts.query.getArtifactVersion(pa.projectId, { artifact_id: "declared", version: 1 }), "what it wrote while it was in effect stays readable");
});

test("RAC-416 S-81 a producer the project cannot be asked about is refused, never passed", t => {
  const p = project(t, bareHome(t));
  assert.throws(() => p.write(OTHER, "example.note", "no-installation"), { ...undeclared, message: /不是这个项目里装着的插件/ }, "not installed in this project");
  assert.throws(() => p.write(pagesManifest.plugin_uuid, "987af777-03f4-45aa-b1ad-b601c5d6ef14", "shipped-undeclared"), undeclared, "a shipped plugin is held to its Manifest");

  const file = join(bareHome(t), "alone.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), alone = openProjectVersionStores(store);
  t.after(() => store.close());
  assert.throws(() => write(alone, DEMO_PROJECT_ID, OTHER, "example.note", "x"), { ...undeclared, message: /没有找到这个项目的插件监督器/ }, "a project with no supervisor");
  const unbind = bindProjectArtifacts(store.db, { alive: () => true, effectiveManifests: () => { throw new Error("cannot ask"); }, knownPluginIds: () => [] });
  t.after(unbind);
  assert.throws(() => write(alone, DEMO_PROJECT_ID, OTHER, "example.note", "y"), { ...undeclared, message: /查不到（cannot ask）/ }, "a supervisor that cannot answer");
});

test("RAC-416 S-81 a project rebuilt from a bundle takes a producer it has not installed, and still holds an installed one to its Manifest", { timeout: 180_000 }, async t => {
  const p = project(t, bareHome(t));
  const asset = (producerId: string, type: string, artifactId: string) => ({ ...restored(p.projectId, producerId, type, artifactId), owner_actor_id: "web-user", availability: "available" as const, lifecycle_state: "active" as const });
  assert.throws(() => write(p.versions, p.projectId, OTHER, "example.note", "ordinary"), undeclared, "an ordinary write for an uninstalled producer is refused");
  assert.equal(restoreArtifactVersions(p.store, p.projectId, [asset(OTHER, "example.note", "restored")])[0]!.replayed, false, "the restore takes the history of a producer not installed here");
  assert.equal(restoreArtifactVersions(p.store, p.projectId, [asset(OTHER, "example.note", "restored")])[0]!.replayed, true, "restoring again changes nothing");
  assert.throws(() => write(p.versions, p.projectId, OTHER, "example.note", "after"), undeclared, "the restored producer still writes nothing until it is installed here");
  assert.equal(p.versions.artifacts.query.getArtifactVersion(p.projectId, { artifact_id: "restored", version: 1 })?.producer_plugin_id, OTHER, "the version keeps the producer the bundle recorded");
  assert.throws(() => restoreArtifactVersions(p.store, p.projectId, [asset(OTHER, "example.note", "second")]), { code: "actions.input_invalid" }, "outside a restore: a project that holds a version the bundle does not bring refuses");
  assert.equal(p.versions.artifacts.query.getArtifactVersion(p.projectId, { artifact_id: "second", version: 1 }), null);
  await p.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  const own = asset(PRODUCER, "example.other", "undeclared");
  assert.throws(() => restoreArtifactVersions(p.store, p.projectId, [asset(OTHER, "example.note", "restored"), own]), undeclared, "an installed producer is held to its Manifest in a restore too");
});

test("RAC-416 S-81 only the restore from a work-assets bundle calls the restore entry", () => {
  // The entry that takes a version from an uninstalled producer: defined with the stores, exported by the Host, called by the restore.
  const allowed = new Set(["apps/local-host/src/project-version-stores.ts", "apps/local-host/src/index.ts", "apps/local-host/src/work-assets.ts", "modules/artifacts/src/index.ts"]);
  const root = join(import.meta.dirname, "..");
  const users = ["apps", "packages", "modules", "plugins", "server", "horizontal"].flatMap(top => productSources(join(root, top)))
    .map(file => relative(root, file)).filter(path => !allowed.has(path) && /restoreArtifactVersions|restoreVersionStores/u.test(readFileSync(join(root, path), "utf8")));
  assert.deepEqual(users, []);
});

test("RAC-417 S-82 a name has one owner in the whole Home: a disabled owner still holds it, and so does one in another project", { timeout: 180_000 }, async t => {
  const { pa, pb } = await twoProjects(t);
  await pb.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"], ["example.note.ref"]))]);
  const take = (definition: PluginDefinition) => () => pa.install(definition);
  assert.throws(take(plugin(OTHER, "1.0.0", ["example.note"])), { ...refusal, message: /example\.note 已由 a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9 声明/ }, "a type held by an installation in another project");
  assert.throws(take(plugin(OTHER, "1.0.0", [], ["example.note.ref"])), { ...refusal, message: /example\.note\.ref 已由 a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9 声明/ }, "a link kind held in another project");
  assert.throws(take(plugin(OTHER, "1.0.0", [pagesManifest.artifacts.produces[0]!.artifact_type_id])), refusal, "a type a shipped plugin owns");
  assert.throws(take(plugin(OTHER, "1.0.0", [], [goalsManifest.artifacts.links![0]!.kind])), refusal, "a link kind a shipped plugin owns");
  // A refused install leaves nothing: what A reads is only the Home's one installation, the one B started (batch 109).
  assert.deepEqual(pa.runtime.list().map(record => record.plugin_id), [PRODUCER], "a refused install leaves no record");

  const installId = pb.supervisor.installation(PRODUCER)!.install_id;
  pb.supervisor.revoke(PRODUCER);
  assert.throws(take(plugin(OTHER, "1.0.0", ["example.note"])), refusal, "disabling the owner does not give the name up");
  await pb.runtime.uninstall(installId, { retain_private_data: true });
  assert.throws(take(plugin(OTHER, "1.0.0", ["example.note"])), refusal, "an uninstall that keeps the data still holds it");
  pb.runtime.install({ definition: plugin(PRODUCER, "1.0.0", ["example.note"], ["example.note.ref"]), deployment: "local", grants: [], });
  await pb.runtime.uninstall(installId, { retain_private_data: false });
  assert.doesNotThrow(take(plugin(OTHER, "1.0.0", ["example.note"])), "the last holder gone without its data lets the name go");
});

test("RAC-417 S-82 every held installation names its own scope and install, and only that exact installation is left out of what others hold", { timeout: 180_000 }, async t => {
  const { home, pa, pb } = await twoProjects(t);
  await pa.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  await pb.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  const [ia, ib] = [pa.supervisor.installation(PRODUCER)!.install_id, pb.supervisor.installation(PRODUCER)!.install_id];
  // One installation in the Home (batch 109): it is held in the Home's scope, whichever projects run it, so its names are held for every project.
  assert.equal(ia, ib, "both projects run the Home's one installation");
  const held = heldInstalls(home).filter(item => item.record.plugin_id === PRODUCER);
  assert.deepEqual(held.map(item => item.scope), [{ kind: "home" }], "the installation names the Home it lives in");
  assert.equal(held[0]!.record.install_id, ia);
  const inHome = (installId: string) => ({ scope: { kind: "home" as const }, install_id: installId });
  const as = (projectId: string, installId: string) => ({ scope: { kind: "project" as const, project_id: projectId }, install_id: installId });
  assert.equal(pluginHeldElsewhere(home, PRODUCER, inHome(ia)), false, "the installation asking is left out of what others hold");
  assert.equal(pluginHeldElsewhere(home, PRODUCER, as(pa.projectId, ia)), true, "an install id under another scope is not the installation asking");
  assert.equal(pluginHeldElsewhere(home, PRODUCER, as(pb.projectId, ia)), true, "nor under another project's");
  assert.equal(pluginHeldElsewhere(home, PRODUCER, null), true, "the Home's own activation leaves nothing out");
  assert.equal(pluginHeldElsewhere(home, PRODUCER, inHome("another-install")), true, "an installation in the same scope that is not the one asking is not left out");
  await pb.runtime.uninstall(ib, { retain_private_data: false });
  assert.equal(pluginHeldElsewhere(home, PRODUCER, null), false, "uninstalled from the Home, it holds nothing in any project");
});

test("RAC-417 S-82 an enable asks too: a second owner that got in cannot be switched on, and an unreadable installation refuses", { timeout: 180_000 }, async t => {
  const { home, pa, pb } = await twoProjects(t);
  await pa.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  pa.supervisor.revoke(PRODUCER);
  // A second owner of the name, put into B by a Runtime that was not asked (a record from before the rule, or a hand-made one).
  const y = plugin(OTHER, "1.0.0", ["example.note"]);
  new PluginRuntime(installRecordsOf(pb.store.db), undefined, { owners: ISOLATED_OWNERS }).install({ definition: y, deployment: "local", grants: [] });
  const state = await pa.supervisor.enable(PRODUCER);
  assert.equal(state.status, "failed", "the enable is refused");
  assert.equal(state.code, "plugin.definition_conflict");
  assert.match(state.message ?? "", /example\.note 已由 ec816a07-64a6-4a90-a5d1-0df59fc85458 声明/);
  assert.equal(artifactTypeDeclarations().get("example.note")?.plugin_id === PRODUCER, false, "and it stays out of the registry");

  // An installation whose Manifest was never kept cannot be read for its names, so it holds every name.
  const z = plugin("221c15dc-3acb-43a4-991e-a4a17e83a154", "1.0.0", ["example.unkept"]);
  const zInstall = new PluginRuntime(installRecordsOf(pb.store.db), undefined, { owners: ISOLATED_OWNERS }).install({ definition: z, deployment: "local", grants: [] }).install;
  installDatabaseFor(pb.store.db).prepare("UPDATE plugin_runtime_installs SET manifest_json = NULL WHERE install_id = ?").run(zInstall.install_id);
  assert.throws(() => pa.install(plugin("c8d11398-b6c7-44fa-a1d4-c0d4b80bb60f", "1.0.0", ["example.third"])), { ...refusal, message: /读不到已装插件 221c15dc-3acb-43a4-991e-a4a17e83a154 的 Manifest/ });
  assert.equal(heldInstalls(home).some(held => held.record.plugin_id === z.manifest.plugin_uuid && held.manifest === null), true);
});

/** A development installation: put in unsigned from a directory, with no release row kept for its Manifest. */
const bare = (definition: PluginDefinition) => ({ definition });

test("RAC-417 S-82 a development installation with no kept Manifest is not refused by its own record, and its running Manifest holds its names", { timeout: 180_000 }, async t => {
  const p = project(t, bareHome(t));
  await p.supervisor.start([bare(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  assert.equal(p.supervisor.state(PRODUCER)?.status ?? "running", "running", "a development installation starts");
  // Its own record has no Manifest to read, and it is the plugin being asked about: the name is its own, so nothing is refused.
  p.supervisor.revoke(PRODUCER);
  assert.equal((await p.supervisor.enable(PRODUCER)).status, "running", "its own enable is not refused by its own record");
  // Another plugin's names are held by the Manifest this project's supervisor is running for it.
  assert.throws(() => p.install(plugin(OTHER, "1.0.0", ["example.note"])), { ...refusal, message: /example\.note 已由 a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9 声明/ }, "a name the running development plugin declares");
  assert.doesNotThrow(() => p.install(plugin("c8d11398-b6c7-44fa-a1d4-c0d4b80bb60f", "1.0.0", ["example.third"])), "a plugin of other names installs next to it");
});

test("RAC-417 S-82 two development installations start together, whichever the supervisor reaches first", { timeout: 180_000 }, async t => {
  const p = project(t, bareHome(t));
  await p.supervisor.start([bare(plugin(PRODUCER, "1.0.0", ["example.note"])), bare(plugin(OTHER, "1.0.0", ["example.other"]))]);
  assert.deepEqual([PRODUCER, OTHER].map(id => p.supervisor.state(id)?.status), ["running", "running"], "both start");
  await p.supervisor.start([bare(plugin(PRODUCER, "1.0.0", ["example.note"])), bare(plugin(OTHER, "1.0.0", ["example.other"]))]);
  assert.deepEqual([PRODUCER, OTHER].map(id => p.supervisor.state(id)?.status), ["running", "running"], "and start again over their records");
});

test("RAC-417 S-82 development installations start again after a restart over the same library, whichever the supervisor reaches first", { timeout: 180_000 }, async t => {
  const home = bareHome(t), first = project(t, home);
  const both = () => [bare(plugin(PRODUCER, "1.0.0", ["example.note"])), bare(plugin(OTHER, "1.0.0", ["example.other"]))];
  await first.supervisor.start(both());
  const again = project(t, home, { file: first.file, projectId: first.projectId });
  await again.supervisor.start(both());
  assert.deepEqual([PRODUCER, OTHER].map(id => again.supervisor.state(id)?.status), ["running", "running"], "a new supervisor over the same records starts both");
});

test("RAC-417 S-82 a development installation stands in only by the content its record is at", { timeout: 180_000 }, async t => {
  const home = bareHome(t), p = project(t, home);
  await p.supervisor.start([bare(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  installDatabaseFor(p.store.db).prepare("UPDATE plugin_runtime_installs SET manifest_json = NULL WHERE json_extract(record_json, '$.plugin_id') = ?").run(PRODUCER);
  const owners = (version: string) => declarationOwnersFor(home, { db: installDatabaseFor(p.store.db), scope: { kind: "project", project_id: p.projectId } },
    id => id === PRODUCER ? plugin(PRODUCER, version, ["example.note"]).manifest : undefined)(plugin(OTHER, "1.0.0", ["example.other"]).manifest);
  assert.deepEqual(owners("1.0.0").filter(owner => owner.plugin_id === PRODUCER).map(owner => owner.plugin_id), [PRODUCER], "the running Manifest of the record's content holds its names");
  assert.throws(() => owners("2.0.0"), { ...refusal, message: /读不到已装插件 a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9 的 Manifest/ }, "a Manifest of other content is not the record's");
});

test("RAC-417 S-82 a development installation in another project that cannot be read still refuses, never passes", { timeout: 180_000 }, async t => {
  const { pa, pb } = await twoProjects(t);
  await pb.supervisor.start([bare(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  installDatabaseFor(pb.store.db).prepare("UPDATE plugin_runtime_installs SET manifest_json = NULL WHERE json_extract(record_json, '$.plugin_id') = ?").run(PRODUCER);
  assert.throws(() => pa.install(plugin(OTHER, "1.0.0", ["example.other"])), { ...refusal, message: /读不到已装插件 a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9 的 Manifest/ }, "only the project that runs it can say what it declares");
});

test("RAC-417 S-82 two Homes in one process do not share names", { timeout: 120_000 }, async t => {
  const one = project(t, bareHome(t)), two = project(t, bareHome(t));
  await one.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  assert.throws(() => one.install(plugin(OTHER, "1.0.0", ["example.note"])), refusal, "in the Home that holds the name");
  assert.doesNotThrow(() => two.install(plugin(OTHER, "1.0.0", ["example.note"])), "another Home's installation does not hold it");
  assert.equal((await one.supervisor.upgrade(PRODUCER, plugin(PRODUCER, "2.0.0", ["example.note", "example.sheet"]))).status, "running", "the owner's own replacement is not another owner");
});

test("F-hc-14: artifactProducerSources isolates project views and artifactActionProvider resolves link kinds dynamically", async t => {
  const home = bareHome(t);
  const p = project(t, home);
  const pluginA = plugin("688c7eea-cd4c-4492-8e5c-0f176c9573fd", "1.0.0", ["example.dyn.a"], ["example.dyn.a.link"]).manifest;
  const pluginB = plugin("758e0f35-a6af-4125-b8d3-70cff0f0b30f", "1.0.0", ["example.dyn.b"], ["example.dyn.b.link"]).manifest;
  const pluginHome = plugin("4b797fdc-fa9d-42ef-9041-5024f1e8f960", "1.0.0", ["example.dyn.home"], ["example.dyn.home.link"]).manifest;

  const provider = artifactActionProvider(
    { project_id: p.projectId, artifacts: p.versions.artifacts, processItems: p.versions.processItems, store: p.store } as never,
    { homeDirectory: home },
  );
  const linksHandler = provider.handlers.find(handler => handler.capability_id === "artifacts.links");
  assert.ok(linksHandler, "artifacts.links handler exists");

  const scope = { kind: "personal" as const, id: p.projectId };
  const ledger = createContextLedger(p.store.db, { initializeSchema: false, authorize: () => true });
  ledger.commands.put({ actor_id: LOCAL_PERSON_ACTOR_ID, scope }, {
    key: "dyn-edge-a",
    source: { module: "plugins", plugin_id: pluginA.plugin_uuid, object_type: "item", id: "item-a", version: null, scope, project_id: p.projectId },
    target: { module: "artifacts", object_type: "artifact_version", id: "art-dyn", version: 1, scope, project_id: p.projectId },
    type: "example.dyn.a.link",
    cause: "dyn-a",
  });
  ledger.commands.put({ actor_id: LOCAL_PERSON_ACTOR_ID, scope }, {
    key: "dyn-edge-b",
    source: { module: "plugins", plugin_id: pluginB.plugin_uuid, object_type: "item", id: "item-b", version: null, scope, project_id: p.projectId },
    target: { module: "artifacts", object_type: "artifact_version", id: "art-dyn", version: 1, scope, project_id: p.projectId },
    type: "example.dyn.b.link",
    cause: "dyn-b",
  });

  const invokeLinks = async () => await linksHandler.handle(
    { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: p.projectId, permissions: ["artifacts:read"], beforeEffect: async () => {} } as never,
    { reference: { artifact_id: "art-dyn", version: 1 } },
  ) as { plugins: Array<{ plugin_id: string }>; other: number };

  const before = await invokeLinks();
  assert.deepEqual(before, { plugins: [], other: 2 }, "before watching, neither dynamic link kind is recognized");

  const unwatchA = installedArtifacts.watch({ project_id: p.projectId, alive: () => true, effectiveManifests: () => [pluginA], knownPluginIds: () => [pluginA.plugin_uuid] });
  const unwatchB = installedArtifacts.watch({ project_id: "other-project", alive: () => true, effectiveManifests: () => [pluginB], knownPluginIds: () => [pluginB.plugin_uuid] });
  const unwatchHome = installedArtifacts.watch({ project_id: null, alive: () => true, effectiveManifests: () => [pluginHome], knownPluginIds: () => [pluginHome.plugin_uuid] });
  try {
    const aIds = artifactProducerSources(p.projectId).map(source => source.plugin_id);
    const bIds = artifactProducerSources("other-project").map(source => source.plugin_id);
    assert.equal(aIds.includes(pluginA.plugin_uuid), true);
    assert.equal(aIds.includes(pluginHome.plugin_uuid), true);
    assert.equal(aIds.includes(pluginB.plugin_uuid), false, "project A must not see project B's artifacts");
    assert.equal(bIds.includes(pluginB.plugin_uuid), true);
    assert.equal(bIds.includes(pluginHome.plugin_uuid), true);
    assert.equal(bIds.includes(pluginA.plugin_uuid), false, "project B must not see project A's artifacts");

    const during = await invokeLinks();
    assert.deepEqual(during.plugins.map(item => item.plugin_id), [pluginA.plugin_uuid], "provider dynamically sees project A's newly watched link kind and excludes project B's");
    assert.equal(during.other, 1);
  } finally {
    unwatchA();
    unwatchB();
    unwatchHome();
  }

  const after = await invokeLinks();
  assert.deepEqual(after, { plugins: [], other: 2 }, "after unwatch, removed link kind is immediately dropped");
});


// --- Consolidated from tests/security-invariants-artifact-link-writers.test.ts ---
{
// ac-artifacts A3 (slices/ac-artifacts.md §3.5), RAC-421 / S-82: a link kind belongs to the Plugin that declares it. An edge of that
// kind written by another module does not count as its link, and once the owner is not in effect the versions it linked stay readable.
const projectId = "link-writers", person: ActionCallContext = { actor_id: "web-user", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId, permissions: ["artifacts:read"] };

function rig(t: m_artifact_link_writers_test.TestContext, linkKinds: ReturnType<typeof m_artifact_link_writers_artifactLinkKinds>) {
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('${projectId}'); CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL);`);
  createArtifactsSchema(db);
  createContextLedgerSchema(db);
  const artifacts = new ArtifactsModule({ db, appendEvent: event => Number(db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid), eventCursor: eventCursorOf(db) });
  const ledger = m_artifact_link_writers_createContextLedger(db, { authorize: () => true });
  const at = { actor_id: "web-user", scope: { kind: "personal" as const, id: projectId } };
  artifacts.commands.registerVersion({ project_id: projectId, actor_id: "web-user", artifact_id: "a", version: 1, artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1,
    producer: { plugin_id: "io.example", binding_signature: "s" }, content: { kind: "inline", payload: { title: "a" } }, ...pinnedArtifact("a") });
  // Batch 44 C6: an object's end names the plugin it is in; the kind's owner is the plugin that declared it, whatever the object kind says.
  const edge = (pluginId: string, id: string) => ledger.commands.put(at, { key: `goal.input:${pluginId}:${id}:a@1`, type: "goal.input", cause: "reason",
    source: { module: "plugins", plugin_id: pluginId, object_type: "goal", id, version: null, scope: at.scope }, target: { module: "artifacts", id: "a", version: 1, scope: at.scope } });
  const actions = new ActionService();
  actions.registerProvider({
    provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: ARTIFACTS_PROVIDER_TITLE, kind: "plugin", project_id: projectId },
    definitions: ARTIFACT_ACTIONS,
    handlers: createArtifactActionHandlers({ projectId, artifacts, ledger: ledger.query, linkKinds, linkSubjects: async (_pluginId, ids) => new Map(ids.map(id => [id, { title: `Goal ${id}`, open: { surface: "goals", id } }] as const)), importSources: () => ({}),
      importDocument: async () => { throw new Error("n/a"); }, openProjectReference: async () => { throw new Error("n/a"); } }),
  });
  return { artifacts, edge, links: () => actions.invoke(person, artifactsActions.links, { reference: { artifact_id: "a", version: 1 } }) };
}

m_artifact_link_writers_test("RAC-421 S-82 an edge of a Goals link kind written by another module is not a Goal's link", async t => {
  const r = rig(t, m_artifact_link_writers_artifactLinkKinds());
  r.edge("io.example", "X1");
  m_artifact_link_writers_assert.deepEqual(await r.links(), { plugins: [], other: 1 }, "another plugin's object of the same kind is counted as some other link, never listed as a Goal");
  r.edge("1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", "G1");
  m_artifact_link_writers_assert.deepEqual(await r.links(), { plugins: [{ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", plugin_title: "Goals",
    objects: [{ id: "G1", title: "Goal G1", role: "input", proposal: false, open: { surface: "goals", id: "G1" } }] }], other: 1 }, "the owner's own edge is");
});

m_artifact_link_writers_test("RAC-421 S-82 with the owner out of effect its kinds are gone, and the versions it linked stay readable", async t => {
  const r = rig(t, new Map());
  r.edge("1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", "G1");
  m_artifact_link_writers_assert.deepEqual(await r.links(), { plugins: [], other: 1 }, "no kind, so no Goal link and no failure");
  m_artifact_link_writers_assert.equal(r.artifacts.query.getArtifactVersion(projectId, { artifact_id: "a", version: 1 })?.artifact_id, "a", "the linked version is still there to read");
});
}

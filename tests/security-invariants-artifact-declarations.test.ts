import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { type TestContext } from "node:test";
import { defineArtifactPreviewAction, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES, IMPORTED_DOCUMENT_TYPE } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createGoalsPlugin, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { readRestoredAssets, restoreWorkAssets } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, artifactActionProvider, artifactLinkKindKey, artifactLinkKinds, artifactProducerSources, artifactTypeDeclarationKey, artifactTypeDeclarations, bindProjectArtifacts, createPluginPlatform, declaredArtifactTypes, heldInstalls, pluginHeldElsewhereExcluding, projectArtifactDeclaration, readHolders, watchPluginManifests, openProjectVersionStores, restoreArtifactVersions, seedDemoBoard, seedUseRules, withFunctionsService, type RestoredArtifactVersion } from "@molis-ai/molis-work-app-local-host";
import { DECLARED_RULE_OPTIONS, declaredRule, declaredUse } from "./fixtures/declared-rules.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { openTestHome } from "./fixtures/test-home.js";
import { installDatabaseFor, installRecordsOf } from "./fixtures/plugin-installations.js";
import m_artifact_link_writers_assert from "node:assert/strict";
import m_artifact_link_writers_test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ArtifactsModule, artifactsActions, createArtifactActionHandlers, createArtifactsSchema, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, ARTIFACT_ACTIONS, ARTIFACTS_PLUGIN_ID, artifactContentDigest, canonicalArtifactJson, libraryBodyOf, libraryBodyUuid, normalizeArtifactPayload } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { createHash } from "node:crypto";
import { createContextLedger as m_artifact_link_writers_createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { artifactLinkKinds as m_artifact_link_writers_artifactLinkKinds } from "@molis-ai/molis-work-app-local-host";
import { eventCursorOf, pinnedArtifact } from "./fixtures/artifacts.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";
import { keepLibraryVersion, libraryHome } from "./fixtures/library-versions.js";

// ac-artifacts A3 step 4 (slices/ac-artifacts.md §3.3, §3.5). RAC-415 the display registry follows the supervisors' installs;
// RAC-416 / S-81 a project's writes are judged by that project's own supervisors, by the Manifest of the installation in effect
// there; RAC-417 & RAC-421 / S-82 (User 2026-12-08 ruling, Decision 70): artifact types and link kinds are scoped by `(plugin_uuid, id)`,
// so distinct plugin UUIDs declaring the same names install and run cleanly without cross-contamination, while edges and writes stay strictly
// attributed to the declaring plugin.

const PRODUCER = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", OTHER = "ec816a07-64a6-4a90-a5d1-0df59fc85458";

/** An installed plugin of another publisher, declaring `types` and link `kinds`. `build` is a label that makes other content under the same UUID (there are no versions). */
function plugin(id: string, build: string, types: string[], kinds: string[] = []): PluginDefinition {
  const previews = types.map(type => defineArtifactPreviewAction(`${type}.preview`, "笔记", []));
  return { manifest: { plugin_uuid: id, name: build === "1.0.0" ? id : `${id} (${build})`,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, ui: { contributions: [], views: [] }, actions: previews,
    artifacts: { produces: types.map(type => ({ artifact_type_id: type, schema_version: 1, title: type, preview: { capability_id: `${type}.preview` } })), consumes: [],
      ...kinds.length ? { links: kinds.map(kind => ({ kind, role: "output" as const })) } : {} } },
  async start() { return { views: [], actions: previews.map(preview => ({ ...preview, async handle() { return { media_type: "text/plain", text: "" }; } })) }; } } as PluginDefinition;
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
  const rig = { home, platform, store, versions, projectId, file, runtime: platform.runtime, supervisor: platform.supervisor,
    write: (producerId: string, type: string, artifactId: string) => write(home, versions, projectId, producerId, type, artifactId),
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
/** An ordinary write of a 成果: a reference to the body the 成果库 keeps in the project's Home (batch 111-3b). */
const write = (home: string, versions: ReturnType<typeof openProjectVersionStores>, projectId: string, producerId: string, type: string, artifactId: string) => keepLibraryVersion(home, versions.artifacts, {
  project_id: projectId, actor_id: "web-user", artifact_id: artifactId, version: 1, artifact_type_id: type, schema_version: 1,
  producer: { plugin_id: producerId, binding_signature: "sig" }, payload: { title: "笔记" },
  origin: { kind: "pinned", subject: { kind: "item", id: artifactId }, revision: "1" }, title: "笔记", media_type: "application/json" });
/** A version as the restore entry takes it: its body the 成果库's own in `projectId` (a reference to it; registration does not need it kept yet). */
const restored = (projectId: string, producerId: string, type: string, artifactId: string) => {
  const version_uuid = crypto.randomUUID();
  return { version_uuid, artifact_id: artifactId, version: 1, artifact_type_id: type, schema_version: 1,
    producer: { plugin_id: producerId, binding_signature: "sig" }, content: libraryBodyOf({ project_id: projectId, version_uuid, artifact_id: artifactId }, { title: "笔记", for: projectId }).content,
    origin: { kind: "pinned" as const, subject: { kind: "item", id: artifactId }, revision: "1" }, title: "笔记", media_type: "application/json" };
};
/** A version as a work-assets bundle records it (format 2): its JSON body, with the digest and size it was fixed with. */
const bundled = (producerId: string, type: string, artifactId: string, payload: unknown = { title: "笔记" }) => {
  const canonical = canonicalArtifactJson(normalizeArtifactPayload(payload));
  return { version_uuid: crypto.randomUUID(), artifact_id: artifactId, version: 1, artifact_type_id: type, schema_version: 1, owner_actor_id: "web-user",
    producer: { plugin_id: producerId, binding_signature: "sig" }, content: { kind: "json" as const, payload } as Record<string, unknown>,
    content_digest: artifactContentDigest(canonical), size_bytes: Buffer.byteLength(canonical), metadata: {} as Record<string, unknown>, scope: "personal" as string,
    origin: { kind: "pinned" as const, subject: { kind: "item", id: artifactId }, revision: "1" }, title: "笔记", media_type: "application/json", trace: [],
    availability: "available" as const, lifecycle_state: "active" as string, supersedes_version: null };
};
/** A picture as a bundle records it: bytes that are not JSON, by their own digest. */
const PICTURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
const bundledPicture = (producerId: string, type: string, artifactId: string) => ({ ...bundled(producerId, type, artifactId), media_type: "image/png",
  content: { kind: "bytes", data_base64: Buffer.from(PICTURE).toString("base64") } as Record<string, unknown>,
  content_digest: `sha256:${createHash("sha256").update(PICTURE).digest("hex")}`, size_bytes: PICTURE.byteLength });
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
const undeclared = { code: "artifacts.artifact.type_undeclared", kind: "invalid", text_key: "common.error.invalid" };
const refusedType = (producer_plugin_id: string, artifact_type_id: string) => ({
  ...undeclared, details: { artifact_type_id, producer_plugin_id },
});
const twoProjects = async (t: TestContext) => {
  const testHome = await openTestHome(t), [a, b] = [await testHome.createProject("项目 A"), await testHome.createProject("项目 B")];
  return { home: testHome.home, withCatalog: testHome.host.configurePersonalPlanning(testHome.home, withMolisWorkProjectCatalog), pa: project(t, testHome.home, { file: a.database_path, projectId: a.project_id }), pb: project(t, testHome.home, { file: b.database_path, projectId: b.project_id }) };
};

/** The production restore creates its catalog identity; every later call opens a new, unsupervised target connection. */
async function restoreTarget(t: TestContext) {
  const home = bareHome(t);
  const bundle = { format: "molis-work-assets", version: 2, source_project_id: "historical-source", title: "恢复", sections: [], artifacts: [], dependencies: [] };
  const created = await restoreWorkAssets(bundle, home);
  const target = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.getProject(created.project_id));
  const p = project(t, home, { file: target.database_path, projectId: target.project_id });
  const asset = (producer: string, type: string, id: string) => bundled(producer, type, id, { title: "笔记", for: id });
  const row = (producer: string, type: string, id: string) => ({ ...restored(p.projectId, producer, type, id), supersedes_version: null, owner_actor_id: "web-user", availability: "available" as const, lifecycle_state: "active" as const });
  // The rows, the journal's cursor, and the assets the Home keeps.
  const state = () => {
    const reopened = new LocalProjectDatabase(target.database_path, { existingOnly: true });
    try { return { artifacts: openProjectVersionStores(reopened).artifacts.query.listArtifacts(p.projectId), cursor: reopened.eventCursor(p.projectId), assets: openAssetBlobStore(home).bytesByOwner() }; }
    finally { reopened.close(); }
  };
  return { home, bundle, p, asset, row, state };
}

test("D0002-01 S-81 a work-assets bundle cannot authorize team sharing, before a Home or recovery record is created", async t => {
  const parent = bareHome(t), home = join(parent, "refused-team-restore");
  const asset = { ...bundled(OTHER, "example.note", "team-forgery"), owner_actor_id: "forged-owner", scope: "team_project",
    team_share_authorized: true, actor_id: "forged-actor" };
  const bundle = { format: "molis-work-assets", version: 2, source_project_id: "source", title: "恢复", sections: [], artifacts: [asset], dependencies: [] };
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
  const r = await restoreTarget(t), asset = r.row(OTHER, "example.note", "kept");
  restoreArtifactVersions(r.p.store, r.p.projectId, [asset]);
  const before = r.state();
  assert.throws(() => restoreArtifactVersions(r.p.store, r.p.projectId, [asset, { ...asset, version_uuid: crypto.randomUUID(), artifact_id: "team-forgery", scope: "team_project" }]), { code: "actions.forbidden" });
  assert.deepEqual(r.state(), before, "a rejected bundle changes neither versions nor the event cursor");
  assert.equal(restoreArtifactVersions(r.p.store, r.p.projectId, [asset])[0]!.replayed, true);
});

test("D0002-06 S-81 a bundle whose body, bytes or original does not match its digest is refused before anything is written: no row, no journal entry, no asset", async t => {
  const r = await restoreTarget(t), before = r.state();
  const json = r.asset(OTHER, "example.note", "json"), picture = bundledPicture(OTHER, "example.picture", "picture");
  // An imported file whose original is over the inline size brings that original beside its body, by the digest and size the body names.
  const original = Buffer.alloc(ARTIFACT_ORIGINAL_INLINE_MAX_BYTES + 1, 1), named = { filename: "大.pdf", mime: "application/pdf",
    sha256: createHash("sha256").update(original).digest("hex"), size_bytes: original.byteLength };
  const document = bundled(OTHER, IMPORTED_DOCUMENT_TYPE, "document", { title: "大", content: "", format: "file", source: "file", source_id: "big", warnings: [], original_file: named });
  const changedOriginal = Buffer.from(original);changedOriginal[0] = 2;
  const tampered = [
    ["a JSON body changed", { ...json, content: { kind: "json", payload: { title: "改过的" } } }],
    ["a JSON body of another size", { ...json, size_bytes: json.size_bytes + 1 }],
    ["bytes changed", { ...picture, content: { kind: "bytes", data_base64: Buffer.from([...PICTURE].reverse()).toString("base64") } }],
    ["bytes of another size", { ...picture, size_bytes: PICTURE.byteLength + 1 }],
    ["an original changed", { ...document, content: { ...document.content, original: { data_base64: changedOriginal.toString("base64") } } }],
    ["an original of another size", { ...document, content: { ...document.content, original: { data_base64: original.subarray(1).toString("base64") } } }],
  ] as const;
  for (const [what, entry] of tampered) {
    // Alongside a version that is whole: the bundle is refused as a whole.
    await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [r.asset(OTHER, "example.note", "whole"), entry] }, r.home),
      { code: "assets.content_mismatch", kind: "invalid", text_key: "workbench.work-assets.error.invalid" }, what);
    assert.deepEqual(r.state(), before, what);
  }
  // A new Home is not even created.
  const parent = bareHome(t);
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [tampered[2][1]] }, join(parent, "never")), { code: "assets.content_mismatch" });
  assert.deepEqual(readdirSync(parent), []);
});

test("D0002-07 S-81 a restored version keeps its producer and its body never lands in the producer's own store: the 成果库 keeps it, and the restore entry refuses any other body", async t => {
  const r = await restoreTarget(t), json = r.asset(OTHER, "example.note", "json"), picture = bundledPicture(OTHER, "example.picture", "picture");
  await restoreWorkAssets({ ...r.bundle, artifacts: [json, picture] }, r.home);
  const store = openAssetBlobStore(r.home);
  for (const entry of [json, picture]) {
    const row = r.state().artifacts.find(version => version.version_uuid === entry.version_uuid)!;
    assert.deepEqual([row.producer_plugin_id, row.producer_binding_signature, row.artifact_type_id, row.content_digest], [OTHER, "sig", entry.artifact_type_id, entry.content_digest]);
    assert.equal(row.content_ref, libraryBodyUuid(r.p.projectId, entry.version_uuid), "a reference to the 成果库's body, never to the producer's own version");
    const kept = store.record(row.content_ref!);
    assert.deepEqual([kept?.owner, kept?.partition_id, kept?.object_id, `sha256:${kept?.sha256}`], [ARTIFACTS_PLUGIN_ID, r.p.projectId, entry.artifact_id, entry.content_digest]);
    assert.equal(store.record(entry.version_uuid), null, "nothing is kept as the producer would keep its own version");
  }
  // The restore entry takes a body the 成果库 keeps in this project, or the placeholder of one not brought; never a producer's, never inline.
  const before = r.state(), base = r.row(OTHER, "example.note", "json");
  const ownerKept = { ...base, version_uuid: json.version_uuid, content: { kind: "reference" as const, content_ref: json.version_uuid, digest: json.content_digest, size_bytes: json.size_bytes } };
  const inline = { ...base, version_uuid: json.version_uuid, content: { kind: "inline" as const, payload: { title: "笔记", for: "json" } } };
  const elsewhere = { ...base, content: { ...base.content, content_ref: libraryBodyUuid("another-project", base.version_uuid) } };
  for (const [what, row] of [["owner-kept", ownerKept], ["inline", inline], ["another project's body", elsewhere]] as const) {
    assert.throws(() => restoreArtifactVersions(r.p.store, r.p.projectId, [row as unknown as RestoredArtifactVersion]), { code: "actions.input_invalid", text_key: "workbench.work-assets.error.invalid" }, what);
  }
  assert.deepEqual(r.state(), before);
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
    refusedType(PRODUCER, "example.secret"));
  assert.deepEqual(r.state(), before, "new connection observes zero new versions, business events or kept bodies after the refusal");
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
  assert.ok(result.warnings.some(warning => warning.key === "workbench.work-assets.warning.producer-missing"));
  const read = await readRestoredAssets(r.home, r.bundle.source_project_id);
  assert.equal(read.artifacts[0]?.producer_plugin_id, OTHER);
  assert.equal(read.artifacts[0]?.artifact_type_id, "example.old");
  assert.deepEqual([read.artifacts[0]?.content_ref, read.artifacts[0]?.content_digest], [libraryBodyUuid(r.p.projectId, asset.version_uuid), asset.content_digest]);
  const before = r.state();
  await restoreWorkAssets({ ...r.bundle, artifacts: [asset] }, r.home);
  assert.deepEqual(r.state(), before, "replay appends no version or event");
  // The ordinary write keeps its body in a scratch Home: a test writer puts the body before it registers and, unlike the 成果库's own writers,
  // does not let go of it when the registration is refused, while the state compared below counts this Home's assets.
  await assert.rejects(() => write(bareHome(t), r.p.versions, r.p.projectId, OTHER, "example.old", "ordinary-after-restore"), undeclared);
  // Other content under the same version: the body kept for it cannot be written over, so nothing changes.
  const other = bundled(OTHER, "example.old", "history", { changed: true }), changed = { ...asset, content: other.content, content_digest: other.content_digest, size_bytes: other.size_bytes };
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [changed] }, r.home), { code: "storage.asset.immutable", text_key: "workbench.storage.error.fixed-version" });
  // Other content under the same line and number but a new UUID: the row is refused, and the body put for it is let go of again.
  const renamed = { ...changed, version_uuid: crypto.randomUUID() };
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [renamed] }, r.home), {
    code: "artifacts.artifact.version_conflict", kind: "invalid", text_key: "workbench.artifacts.error.version-conflict",
    details: { artifact_id: asset.artifact_id, version: asset.version },
  });
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [r.asset(OTHER, "example.old", "outside")] }, r.home), { code: "actions.input_invalid" });
  assert.deepEqual(r.state(), before);
});

test("RAC-416-R2 S-81 production restore refuses a missing exact release and an unreadable installation table without writes", async t => {
  const r = await restoreTarget(t), definition = plugin(PRODUCER, "1.0.0", ["example.note"]);
  const install = r.p.install(definition).install;
  // Simulate a persisted install whose stored manifest_json was wiped (unreadable declaration).
  installDatabaseFor(r.p.store.db).prepare("UPDATE plugin_runtime_installs SET manifest_json = NULL WHERE install_id = ?").run(install.install_id);
  const before = r.state(), asset = r.asset(PRODUCER, "example.note", "unreadable-release");
  await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [asset] }, r.home), refusedType(PRODUCER, "example.note"));
  assert.deepEqual(r.state(), before);
  // Corrupt a row in the Home's install table; the restore's new connection must observe the refusal without writing.
  installDatabaseFor(r.p.store.db).prepare("INSERT INTO plugin_runtime_installs (install_id, record_json) VALUES (?, ?)").run("corrupt-install", "{not-json");
  try {
    await assert.rejects(() => restoreWorkAssets({ ...r.bundle, artifacts: [r.asset(OTHER, "example.old", "unreadable-installs")] }, r.home),
      refusedType(OTHER, "example.old"));
    assert.deepEqual(r.state(), before);
  } finally { installDatabaseFor(r.p.store.db).prepare("DELETE FROM plugin_runtime_installs WHERE install_id = ?").run("corrupt-install"); }
});

test("RAC-417-R1 S-82 a missing catalog project's library keeps Home install rules intact while distinct UUIDs may declare the same artifact type", async t => {
  const { home, pa, pb, withCatalog } = await twoProjects(t);
  await pa.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  await pb.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  const [ia, ib] = [pa.supervisor.installation(PRODUCER)!.install_id, pb.supervisor.installation(PRODUCER)!.install_id];
  assert.equal(ia, ib, "both projects run the Home's one installation (batch 109)");
  seedUseRules(home, { provider_id: PRODUCER, plugin_id: PRODUCER, title: "笔记", kind: "plugin" }, [declaredUse("example.pick", declaredRule("restore_rule_hold"))], DECLARED_RULE_OPTIONS);
  const rule = () => withFunctionsService(home, service => service.getByKey("restore_rule_hold"), DECLARED_RULE_OPTIONS);
  const before = withFunctionsService(home, service => service.addSample(rule()!.id, { input: "安装时写下的用户样例" }), DECLARED_RULE_OPTIONS);
  const target = await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(pb.projectId));
  const missing = target.database_path + ".temporarily-unavailable";
  renameSync(target.database_path, missing);
  try {
    await t.test("RAC-417-R1 missing library: distinct UUIDs declaring the same or different artifact type install cleanly", async () => {
      const sameType = pa.install(plugin(OTHER, "1.0.0", ["example.note"])).install;
      await pa.runtime.uninstall(sameType.install_id, { retain_private_data: false });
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
  assert.equal(pluginHeldElsewhereExcluding(readHolders(home, null), PRODUCER, null, []), false, "uninstalled from the Home, it holds nothing in any project");
});

test("RAC-415 the registry follows an installed Plugin's Manifest through enable, disable, upgrade and uninstall", async t => {
  const p = project(t, bareHome(t));
  const sources = () => artifactProducerSources(p.projectId, p.home);
  const currentTypes = () => declaredArtifactTypes(sources()).map(type => type.artifact_type_id);
  assert.equal(currentTypes().includes("example.note"), false);
  const report = await p.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"], ["example.note.ref"]))]);
  assert.deepEqual(report.failed, []);
  assert.equal(currentTypes().includes("example.note"), true, "installed and in effect: its type is declared");
  assert.equal(artifactTypeDeclarations(sources()).get(artifactTypeDeclarationKey(PRODUCER, "example.note"))?.plugin_id, PRODUCER);
  assert.equal(artifactLinkKinds(sources()).get(artifactLinkKindKey(PRODUCER, "example.note.ref"))?.plugin_id, PRODUCER, "its link kind is read from its Manifest");

  p.supervisor.revoke(PRODUCER);
  assert.equal(currentTypes().includes("example.note"), false, "disabled: nothing it declares is read");
  assert.equal(artifactLinkKinds(sources()).has(artifactLinkKindKey(PRODUCER, "example.note.ref")), false);
  await p.supervisor.enable(PRODUCER);
  assert.equal(currentTypes().includes("example.note"), true, "enabled again");

  await p.platform.upgrade(PRODUCER, plugin(PRODUCER, "2.0.0", ["example.note", "example.sheet"]));
  assert.equal(currentTypes().includes("example.sheet"), true, "upgraded: the new Manifest is the one read");
  assert.equal(artifactLinkKinds(sources()).has(artifactLinkKindKey(PRODUCER, "example.note.ref")), false, "...and a kind the new Manifest dropped is gone");

  await p.runtime.uninstall(p.supervisor.installation(PRODUCER)!.install_id, { retain_private_data: false });
  assert.equal(currentTypes().includes("example.note") || currentTypes().includes("example.sheet"), false, "uninstalled");
});

test("RAC-415 a built-in Plugin that is not in effect declares nothing, and Goals disabled leaves no link kinds", async t => {
  const p = project(t, bareHome(t));
  const sources = () => artifactProducerSources(p.projectId, p.home);
  // Goals' declarations (its link kinds, its actions) with the pages and routes it serves left out, so a bare start redeems all it declares.
  // Its presentation goes too (batch 15): its overview opens a stage view, and with no views the Runtime rightly refuses that declaration.
  // So does the event it hears only to read those views again: with no page to refresh, nothing would answer it.
  // Goals is the Host's own build, so the Host registers it as its own, as the Host starts it, with the prompt bodies its Manifest declares.
  const { presentation: _shown, databases: _databases, sync: _sync, events: _events, ...declared } = structuredClone(goalsManifest);
  const manifest = { ...declared, ui: { locales: goalsManifest.ui.locales, contributions: [], views: [] }, routes: [] } as typeof goalsManifest;
  const report = await p.platform.start([preinstalledEntry(p.platform, { manifest, prompt_bodies: createGoalsPlugin().prompt_bodies, async start() { return { views: [], actions: (manifest.actions ?? []).map(action => ({ ...action, async handle() { return {}; } })) }; } } as PluginDefinition)]);
  assert.deepEqual(report.failed, []);
  assert.equal(artifactLinkKinds(sources()).has(artifactLinkKindKey(goalsManifest.plugin_uuid, "goal.input")), true);
  p.supervisor.revoke(goalsManifest.plugin_uuid);
  assert.equal(artifactLinkKinds(sources()).size, 0, "Goals absent: no kinds");
  const pagesType = pagesManifest.artifacts.produces[0]!.artifact_type_id;
  assert.equal(declaredArtifactTypes(sources()).some(type => type.artifact_type_id === pagesType), false, "the release list alone contributes no project declarations");
  const other = await openTestHome(t);
  const member = await other.createProject("Pages without a running supervisor", [pagesManifest.plugin_uuid]);
  await other.host.closeProject(member.reference);
  assert.equal(declaredArtifactTypes(artifactProducerSources(member.project_id, other.home)).some(type => type.artifact_type_id === pagesType), true,
    "a sleeping project reads its member's installed Manifest");
  assert.equal(declaredArtifactTypes(sources()).some(type => type.artifact_type_id === pagesType), false, "another Home's installation cannot supply it");
});

test("RAC-415 a supervisor whose project closed no longer answers; any other failure of a view is not swallowed", () => {
  let open = true;
  const unwatch = watchPluginManifests({ alive: () => open, effectiveManifests: () => [], knownPluginIds: () => [] as string[] });
  const broken = watchPluginManifests({ alive: () => true, effectiveManifests: () => { throw new Error("the view broke"); }, knownPluginIds: () => [] });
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
  let declaredUuid!: string;
  await assert.doesNotReject(async () => { declaredUuid = (await pa.write(PRODUCER, "example.note", "declared")).artifact.version_uuid; }, "a declared type is written");
  await assert.rejects(() => pa.write(PRODUCER, "example.secret", "undeclared"), refusedType(PRODUCER, "example.secret"));

  const installed = homeRows();
  pa.supervisor.revoke(PRODUCER);
  assert.equal(pa.supervisor.state(PRODUCER)?.code, "plugin.revoked");
  await assert.rejects(() => pa.write(PRODUCER, "example.note", "disabled-in-a"), refusedType(PRODUCER, "example.note"), "disabled in A though B has it enabled");
  await assert.doesNotReject(() => pb.write(PRODUCER, "example.note", "enabled-in-b"), "A's disable does not refuse B's writes");
  assert.deepEqual(homeRows(), installed, "a project's disable leaves the Home's installation row as it was");
  await pa.supervisor.enable(PRODUCER);
  await assert.doesNotReject(() => pa.write(PRODUCER, "example.note", "enabled-again"));
  pb.supervisor.revoke(PRODUCER);
  assert.equal(pb.supervisor.state(PRODUCER)?.code, "plugin.revoked");
  await assert.rejects(() => pb.write(PRODUCER, "example.note", "disabled-in-b"), refusedType(PRODUCER, "example.note"), "disabled in B");
  await assert.doesNotReject(() => pa.write(PRODUCER, "example.note", "still-enabled-in-a"), "B's disable does not refuse A's writes");
  assert.deepEqual(homeRows(), installed, "B's disable leaves the Home's installation row as it was");
  await pb.supervisor.enable(PRODUCER);

  // A replacement updates the Home's installation. A's old activation owns neither the old declaration nor the replacement.
  await pb.platform.upgrade(PRODUCER, plugin(PRODUCER, "2.0.0", ["example.note", "example.sheet"]));
  assert.equal(homeRows()[0]?.manifest_digest, pluginManifestDigest(plugin(PRODUCER, "2.0.0", ["example.note", "example.sheet"]).manifest), "the upgrade moves the Home's one installation");
  await assert.doesNotReject(() => pb.write(PRODUCER, "example.sheet", "v2-in-b"), "B runs v2, which declares the sheet");
  await assert.rejects(() => pa.write(PRODUCER, "example.sheet", "v2-in-a"), undeclared);
  await assert.rejects(() => pa.write(PRODUCER, "example.note", "v1-in-a"), undeclared);

  // An uninstall is the Home's one installation's as well: it is out of effect in every project.
  await pb.runtime.uninstall(pb.supervisor.installation(PRODUCER)!.install_id, { retain_private_data: false });
  assert.equal(homeRows().some(row => row.state !== "uninstalled"), false);
  await assert.rejects(() => pb.write(PRODUCER, "example.note", "uninstalled-in-b"), refusedType(PRODUCER, "example.note"), "uninstalled");
  await assert.rejects(() => pa.write(PRODUCER, "example.note", "uninstalled-in-a"), refusedType(PRODUCER, "example.note"), "uninstalled from the Home, so from A too");
  assert.ok(pa.versions.artifacts.query.getArtifactVersion(pa.projectId, { version_uuid: declaredUuid }), "what it wrote while it was in effect stays readable");
});

test("RAC-416 S-81 a producer the project cannot be asked about is refused, never passed", async t => {
  const p = project(t, bareHome(t));
  assert.equal(p.runtime.list().some(row => row.plugin_id === OTHER), false);
  await assert.rejects(() => p.write(OTHER, "example.note", "no-installation"), refusedType(OTHER, "example.note"), "not installed in this project");
  await assert.rejects(() => p.write(pagesManifest.plugin_uuid, "987af777-03f4-45aa-b1ad-b601c5d6ef14", "shipped-undeclared"), undeclared, "a shipped plugin is held to its Manifest");

  const aloneHome = bareHome(t), file = join(aloneHome, "alone.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), alone = openProjectVersionStores(store);
  t.after(() => store.close());
  await assert.rejects(() => write(aloneHome, alone, DEMO_PROJECT_ID, OTHER, "example.note", "x"), refusedType(OTHER, "example.note"), "a project with no supervisor");
  let lookups = 0;
  const unbind = bindProjectArtifacts(store.db, { alive: () => true, effectiveManifests: () => { lookups++; throw new Error("cannot ask"); }, knownPluginIds: () => [] });
  t.after(unbind);
  await assert.rejects(() => write(aloneHome, alone, DEMO_PROJECT_ID, OTHER, "example.note", "y"), refusedType(OTHER, "example.note"), "a supervisor that cannot answer");
  assert.equal(lookups, 1, "the write consulted the failing supervisor");
  assert.deepEqual(alone.artifacts.query.listArtifacts(DEMO_PROJECT_ID), []);
});

test("RAC-416 S-81 a project rebuilt from a bundle takes a producer it has not installed, and still holds an installed one to its Manifest", { timeout: 180_000 }, async t => {
  const p = project(t, bareHome(t));
  const asset = (producerId: string, type: string, artifactId: string) => ({ ...restored(p.projectId, producerId, type, artifactId), owner_actor_id: "web-user", availability: "available" as const, lifecycle_state: "active" as const });
  const history = asset(OTHER, "example.note", "restored"), second = asset(OTHER, "example.note", "second");
  await assert.rejects(() => write(p.home, p.versions, p.projectId, OTHER, "example.note", "ordinary"), undeclared, "an ordinary write for an uninstalled producer is refused");
  assert.equal(restoreArtifactVersions(p.store, p.projectId, [history])[0]!.replayed, false, "the restore takes the history of a producer not installed here");
  assert.equal(restoreArtifactVersions(p.store, p.projectId, [history])[0]!.replayed, true, "restoring again changes nothing");
  await assert.rejects(() => write(p.home, p.versions, p.projectId, OTHER, "example.note", "after"), undeclared, "the restored producer still writes nothing until it is installed here");
  assert.equal(p.versions.artifacts.query.getArtifactVersion(p.projectId, { version_uuid: history.version_uuid })?.producer_plugin_id, OTHER, "the version keeps the producer the bundle recorded");
  assert.throws(() => restoreArtifactVersions(p.store, p.projectId, [second]), { code: "actions.input_invalid" }, "outside a restore: a project that holds a version the bundle does not bring refuses");
  assert.equal(p.versions.artifacts.query.getArtifactVersion(p.projectId, { version_uuid: second.version_uuid }), null);
  await p.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  const own = asset(PRODUCER, "example.other", "undeclared");
  assert.throws(() => restoreArtifactVersions(p.store, p.projectId, [history, own]), undeclared, "an installed producer is held to its Manifest in a restore too");
});

test("RAC-416 S-81 a restored version stays its producer's when another plugin declaring the same type name is installed first (BL-647)", { timeout: 180_000 }, async t => {
  const p = project(t, bareHome(t));
  const asset = { ...restored(p.projectId, OTHER, "example.note", "restored"), owner_actor_id: "web-user", availability: "available" as const, lifecycle_state: "active" as const };
  restoreArtifactVersions(p.store, p.projectId, [asset]);
  const version = () => p.versions.artifacts.query.getArtifactVersion(p.projectId, { version_uuid: asset.version_uuid })!;
  const next = (producerId: string) => p.versions.artifacts.commands.registerVersion({ ...restored(p.projectId, producerId, "example.note", "restored"),
    project_id: p.projectId, actor_id: "web-user", version: 2, supersedes_version: 1 });
  await p.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  assert.equal(projectArtifactDeclaration(p.store.db, version()), undefined, "the restored version has no declaration to preview by while its producer is not installed, though another plugin declares the type name");
  assert.throws(() => next(PRODUCER), { code: "artifacts.artifact.producer_mismatch" }, "the plugin that declares the same type name cannot continue the restored line");
  assert.equal(projectArtifactDeclaration(p.store.db, (await p.write(PRODUCER, "example.note", "own")).artifact)?.plugin_id, PRODUCER, "it still writes and previews its own");
  await p.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"])), entry(plugin(OTHER, "1.0.0", ["example.note"]))]);
  assert.equal(projectArtifactDeclaration(p.store.db, version())?.plugin_id, OTHER, "once the recorded producer is installed, the restored version previews by its declaration");
  assert.equal(next(OTHER).artifact.version, 2, "and the recorded producer continues the line");
});

test("RAC-416 S-81 only the restore from a work-assets bundle calls the restore entry", () => {
  // The entry that takes a version from an uninstalled producer: defined with the stores, exported by the Host, called by the restore.
  const allowed = new Set(["apps/local-host/src/project-version-stores.ts", "apps/local-host/src/index.ts", "apps/local-host/src/work-assets.ts"]);
  const root = join(import.meta.dirname, "..");
  const users = ["apps", "packages", "modules", "plugins", "server", "horizontal"].flatMap(top => productSources(join(root, top)))
    .map(file => relative(root, file)).filter(path => !allowed.has(path) && /restoreArtifactVersions/u.test(readFileSync(join(root, path), "utf8")));
  assert.deepEqual(users, []);
});

test("RAC-417 S-82 artifact types and link kinds are scoped by (plugin_uuid, id): two distinct UUIDs declaring the same names both install, enable, and run without cross-contamination", { timeout: 180_000 }, async t => {
  const { pa, pb } = await twoProjects(t);
  const THIRD = "c8d11398-b6c7-44fa-a1d4-c0d4b80bb60f";
  const shippedType = pagesManifest.artifacts.produces[0]!.artifact_type_id;
  const shippedLink = goalsManifest.artifacts.links![0]!.kind;

  // Two distinct UUIDs declaring the same artifact type and link kind both install and start in the same project and across projects.
  await pb.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"], ["example.note.ref"]))]);
  const report = await pa.supervisor.start([
    entry(plugin(PRODUCER, "1.0.0", ["example.note"], ["example.note.ref"])),
    entry(plugin(OTHER, "1.0.0", ["example.note", shippedType], ["example.note.ref", shippedLink])),
    entry(plugin(THIRD, "1.0.0", ["example.other"])),
  ]);
  assert.deepEqual(report.failed, [], "distinct UUIDs sharing artifact_type_id and links[].kind (including shipped names) start cleanly");

  const declarations = artifactTypeDeclarations(artifactProducerSources(pa.projectId, pa.home));
  assert.equal(declarations.get(artifactTypeDeclarationKey(PRODUCER, "example.note"))?.plugin_id, PRODUCER);
  assert.equal(declarations.get(artifactTypeDeclarationKey(OTHER, "example.note"))?.plugin_id, OTHER);
  assert.equal(declarations.get(artifactTypeDeclarationKey(OTHER, shippedType))?.plugin_id, OTHER);

  const kinds = artifactLinkKinds(artifactProducerSources(pa.projectId, pa.home));
  assert.equal(kinds.get(artifactLinkKindKey(PRODUCER, "example.note.ref"))?.plugin_id, PRODUCER);
  assert.equal(kinds.get(artifactLinkKindKey(OTHER, "example.note.ref"))?.plugin_id, OTHER);
  assert.equal(kinds.get(artifactLinkKindKey(OTHER, shippedLink))?.plugin_id, OTHER);

  // Both declaring plugins write example.note under their own producer_plugin_id, while THIRD (which did not declare it) is still refused (S-81).
  const aVer = (await pa.write(PRODUCER, "example.note", "note-a")).artifact;
  const bVer = (await pa.write(OTHER, "example.note", "note-b")).artifact;
  assert.equal(projectArtifactDeclaration(pa.store.db, aVer)?.plugin_id, PRODUCER);
  assert.equal(projectArtifactDeclaration(pa.store.db, bVer)?.plugin_id, OTHER);
  await assert.rejects(() => pa.write(THIRD, "example.note", "note-c"), refusedType(THIRD, "example.note"));

  // Disabling PRODUCER drops only (PRODUCER, ...) entries; (OTHER, ...) remains active and writable.
  pa.supervisor.revoke(PRODUCER);
  const afterDisableDecls = artifactTypeDeclarations(artifactProducerSources(pa.projectId, pa.home));
  const afterDisableKinds = artifactLinkKinds(artifactProducerSources(pa.projectId, pa.home));
  assert.equal(afterDisableDecls.has(artifactTypeDeclarationKey(PRODUCER, "example.note")), false);
  assert.equal(afterDisableDecls.get(artifactTypeDeclarationKey(OTHER, "example.note"))?.plugin_id, OTHER);
  assert.equal(afterDisableKinds.has(artifactLinkKindKey(PRODUCER, "example.note.ref")), false);
  assert.equal(afterDisableKinds.get(artifactLinkKindKey(OTHER, "example.note.ref"))?.plugin_id, OTHER);
  await assert.rejects(() => pa.write(PRODUCER, "example.note", "note-a-disabled"), refusedType(PRODUCER, "example.note"));
  await assert.doesNotReject(() => pa.write(OTHER, "example.note", "note-b-still-enabled"));
  assert.equal((await pa.supervisor.enable(PRODUCER)).status, "running", "re-enabling PRODUCER alongside OTHER succeeds");
});

test("RAC-417 S-82 every held installation names its own scope and install, and only that exact installation is left out of what others hold", { timeout: 180_000 }, async t => {
  const { home, pa, pb } = await twoProjects(t);
  await pa.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  await pb.supervisor.start([entry(plugin(PRODUCER, "1.0.0", ["example.note"]))]);
  const [ia, ib] = [pa.supervisor.installation(PRODUCER)!.install_id, pb.supervisor.installation(PRODUCER)!.install_id];
  // One installation in the Home (batch 109): it is held in the Home's scope, whichever projects run it.
  assert.equal(ia, ib, "both projects run the Home's one installation");
  const held = heldInstalls(home).filter(item => item.record.plugin_id === PRODUCER);
  assert.deepEqual(held.map(item => item.scope), [{ kind: "home" }], "the installation names the Home it lives in");
  assert.equal(held[0]!.record.install_id, ia);
  const holders = readHolders(home, ia);
  assert.equal(pluginHeldElsewhereExcluding(holders, PRODUCER, ia, [{ kind: "home" }]), false, "the installation asking is left out of what others hold");
  assert.equal(pluginHeldElsewhereExcluding(holders, PRODUCER, ia, [{ kind: "project", project_id: pa.projectId }]), false, "since batch 109 the Home row is the installation itself across partitions");
  assert.equal(pluginHeldElsewhereExcluding(holders, PRODUCER, null, []), true, "leaving nothing out sees the live installation");
  assert.equal(pluginHeldElsewhereExcluding(holders, PRODUCER, "another-install", [{ kind: "home" }]), true, "an installation in the same scope that is not the one asking is not left out");
  assert.equal(pluginHeldElsewhereExcluding(null, PRODUCER, ia, [{ kind: "home" }]), true, "an unreadable Home fails closed and keeps the plugin held");
  await pb.runtime.uninstall(ib, { retain_private_data: false });
  assert.equal(pluginHeldElsewhereExcluding(readHolders(home, null), PRODUCER, null, []), false, "uninstalled from the Home, it holds nothing in any project");
});

/** A development installation: put in unsigned from a directory, with no release row kept for its Manifest. */
const bare = (definition: PluginDefinition) => ({ definition });

test("RAC-417 S-82 two development installations declaring the same artifact type start together and restart cleanly", { timeout: 180_000 }, async t => {
  const home = bareHome(t), first = project(t, home);
  const both = () => [bare(plugin(PRODUCER, "1.0.0", ["example.note"])), bare(plugin(OTHER, "1.0.0", ["example.note"]))];
  await first.supervisor.start(both());
  assert.deepEqual([PRODUCER, OTHER].map(id => first.supervisor.state(id)?.status), ["running", "running"], "both start with the same artifact type");
  const again = project(t, home, { file: first.file, projectId: first.projectId });
  await again.supervisor.start(both());
  assert.deepEqual([PRODUCER, OTHER].map(id => again.supervisor.state(id)?.status), ["running", "running"], "a new supervisor over the same records starts both");
  assert.equal((await again.supervisor.upgrade(PRODUCER, plugin(PRODUCER, "2.0.0", ["example.note", "example.sheet"]))).status, "running");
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
  const ledger = createContextLedger(p.store.db, { authorize: () => true });
  ledger.commands.put({ actor_id: LOCAL_PERSON_ACTOR_ID, scope }, {
    key: "dyn-edge-a",
    source: { module: "plugins", plugin_id: pluginA.plugin_uuid, object_type: "item", id: "item-a", version: null, scope, project_id: p.projectId },
    target: { module: "artifacts", object_type: "artifact_version", id: "9176a795-5743-4fe5-8ec8-ea30680c8a6e", version: null, scope, project_id: p.projectId },
    type: "example.dyn.a.link",
    cause: "dyn-a",
  });
  ledger.commands.put({ actor_id: LOCAL_PERSON_ACTOR_ID, scope }, {
    key: "dyn-edge-b",
    source: { module: "plugins", plugin_id: pluginB.plugin_uuid, object_type: "item", id: "item-b", version: null, scope, project_id: p.projectId },
    target: { module: "artifacts", object_type: "artifact_version", id: "9176a795-5743-4fe5-8ec8-ea30680c8a6e", version: null, scope, project_id: p.projectId },
    type: "example.dyn.b.link",
    cause: "dyn-b",
  });

  const invokeLinks = async () => await linksHandler.handle(
    { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: p.projectId, permissions: ["artifacts:read"], beforeEffect: async () => {} } as never,
    { reference: { version_uuid: "9176a795-5743-4fe5-8ec8-ea30680c8a6e" } },
  ) as { plugins: Array<{ plugin_id: string }>; other: number };

  const before = await invokeLinks();
  assert.deepEqual(before, { plugins: [], other: 2 }, "before watching, neither dynamic link kind is recognized");

  const unwatchA = watchPluginManifests({ project_id: p.projectId, alive: () => true, effectiveManifests: () => [pluginA], knownPluginIds: () => [pluginA.plugin_uuid] }, p.projectId, home);
  const unwatchB = watchPluginManifests({ project_id: "other-project", alive: () => true, effectiveManifests: () => [pluginB], knownPluginIds: () => [pluginB.plugin_uuid] }, "other-project", home);
  const unwatchHome = watchPluginManifests({ project_id: null, alive: () => true, effectiveManifests: () => [pluginHome], knownPluginIds: () => [pluginHome.plugin_uuid] }, null, home);
  try {
    const aIds = artifactProducerSources(p.projectId, home).map(source => source.plugin_id);
    const bIds = artifactProducerSources("other-project", home).map(source => source.plugin_id);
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

async function rig(t: m_artifact_link_writers_test.TestContext, linkKinds: ReturnType<typeof m_artifact_link_writers_artifactLinkKinds>) {
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('${projectId}'); CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL);`);
  createArtifactsSchema(db);
  createContextLedgerSchema(db);
  const artifacts = new ArtifactsModule({ db, appendEvent: event => Number(db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid), eventCursor: eventCursorOf(db) });
  const ledger = m_artifact_link_writers_createContextLedger(db, { authorize: () => true });
  const at = { actor_id: "web-user", scope: { kind: "personal" as const, id: projectId } };
  // The body the 成果库 keeps (batch 111-3b) needs a Home; nothing here reads it.
  const { artifact: { version_uuid } } = await keepLibraryVersion(libraryHome(t), artifacts, { project_id: projectId, actor_id: "web-user", artifact_id: "a", version: 1, artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1,
    producer: { plugin_id: "io.example", binding_signature: "s" }, payload: { title: "a" }, ...pinnedArtifact("a") });
  // Batch 44 C6: an object's end names the plugin it is in; the kind's owner is the plugin that declared it, whatever the object kind says.
  const edge = (pluginId: string, id: string) => ledger.commands.put(at, { key: `goal.input:${pluginId}:${id}:a@1`, type: "goal.input", cause: "reason",
    source: { module: "plugins", plugin_id: pluginId, object_type: "goal", id, version: null, scope: at.scope }, target: { module: "artifacts", id: version_uuid, version: null, scope: at.scope } });
  const actions = new ActionService();
  actions.registerProvider({
    provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: ARTIFACTS_PROVIDER_TITLE, kind: "plugin", project_id: projectId },
    definitions: ARTIFACT_ACTIONS,
    handlers: createArtifactActionHandlers({ projectId, artifacts, ledger: ledger.query, linkKinds, linkSubjects: async (pluginId, ids) => new Map(ids.map(id => [id, { title: pluginId === goalsManifest.plugin_uuid ? `Goal ${id}` : `Other ${id}`, open: { surface: pluginId, id } }] as const)), importSources: () => ({}),
      importDocument: async () => { throw new Error("n/a"); }, openProjectReference: async () => { throw new Error("n/a"); } }),
  });
  return { artifacts, edge, version_uuid, links: () => actions.invoke(person, artifactsActions.links, { reference: { version_uuid } }) };
}

m_artifact_link_writers_test("RAC-421 S-82 an edge of a link kind is attributed strictly by (plugin_uuid, kind): undeclared writers never count, and two declaring plugins never cross-contaminate", async t => {
  const goalsId = goalsManifest.plugin_uuid;
  const otherSource = { plugin_id: OTHER, name: "Other Goals", surface: OTHER, actions: [],
    artifacts: { produces: [], consumes: [], links: [{ kind: "goal.input", role: "output" as const }] } };
  const r = await rig(t, m_artifact_link_writers_artifactLinkKinds([...artifactProducerSources(), otherSource]));
  r.edge("io.example", "X1");
  m_artifact_link_writers_assert.deepEqual(await r.links(), { plugins: [], other: 1 }, "an undeclared plugin's object of the same kind is counted only as other, never listed under any declaring plugin");
  r.edge(goalsId, "G1");
  r.edge(OTHER, "O1");
  const result = await r.links() as { plugins: Array<{ plugin_id: string; plugin_title: string; objects: unknown[] }>; other: number };
  m_artifact_link_writers_assert.equal(result.other, 1);
  m_artifact_link_writers_assert.deepEqual(result.plugins.sort((a, b) => a.plugin_id.localeCompare(b.plugin_id)), [
    { plugin_id: goalsId, plugin_title: "Goals", objects: [{ id: "G1", title: "Goal G1", role: "input", proposal: false, open: { surface: goalsId, id: "G1" } }] },
    { plugin_id: OTHER, plugin_title: "Other Goals", objects: [{ id: "O1", title: "Other O1", role: "output", proposal: false, open: { surface: OTHER, id: "O1" } }] },
  ].sort((a, b) => a.plugin_id.localeCompare(b.plugin_id)), "each declaring plugin gets strictly its own edge with its own role and surface");
});

m_artifact_link_writers_test("RAC-421 S-82 with the owner out of effect its kinds are gone, and the versions it linked stay readable", async t => {
  const r = await rig(t, new Map());
  r.edge(goalsManifest.plugin_uuid, "G1");
  m_artifact_link_writers_assert.deepEqual(await r.links(), { plugins: [], other: 1 }, "no kind, so no Goal link and no failure");
  m_artifact_link_writers_assert.equal(r.artifacts.query.getArtifactVersion(projectId, { version_uuid: r.version_uuid })?.artifact_id, "a", "the linked version is still there to read");
});
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  IMPORTED_DOCUMENT_TYPE, WORK_ASSET_BUNDLE_FORMAT, WORK_ASSET_BUNDLE_VERSION, WORK_ASSET_VERSION_MAX_BYTES,
  type WorkAssetBundle, type WorkAssetLeftOut, type WorkAssetVersion,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import {
  ARTIFACT_PRODUCER, ArtifactsModule, artifactContentDigest, artifactContentSize, canonicalArtifactJson,
  createArtifactsSchema, installArtifactReplicationJournal, libraryBodyOf, libraryBodyUuid,
  type ArtifactsSqliteDatabase,
} from "@molis-ai/molis-work-module-artifacts";
import { PersonalSync } from "@molis-ai/molis-work-module-sync-replication";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { readRestoredAssets, restoreWorkAssets } from "@molis-ai/molis-work-app-local-host";
import { createPersonalArtifactRegistration, LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { personalSyncFixture } from "./fixtures/personal-sync-coordinator.js";

const UNINSTALLED_PRODUCER = { plugin_id: "3fcbfd13-5353-4ea8-8119-111e4bff3529" };

function jsonEntry(overrides: {
  artifact_id: string;
  version?: number;
  title: string;
  payload: Record<string, string>;
  availability?: "available" | "unavailable";
  lifecycle_state?: "active" | "archived";
}): WorkAssetVersion {
  const canonical = canonicalArtifactJson(overrides.payload);
  return {
    version_uuid: randomUUID(),
    artifact_id: overrides.artifact_id,
    version: overrides.version ?? 1,
    artifact_type_id: IMPORTED_DOCUMENT_TYPE,
    schema_version: 1,
    owner_actor_id: "desktop",
    producer: ARTIFACT_PRODUCER,
    content: { kind: "json", payload: overrides.payload },
    content_digest: artifactContentDigest(canonical),
    size_bytes: artifactContentSize(canonical),
    metadata: {},
    scope: "personal",
    origin: { kind: "imported", file_name: `${overrides.artifact_id}.md` },
    title: overrides.title,
    media_type: "text/markdown",
    trace: [],
    availability: overrides.availability ?? "available",
    lifecycle_state: overrides.lifecycle_state ?? "active",
    supersedes_version: null,
  };
}

function unavailableEntry(overrides: {
  artifact_id: string;
  version?: number;
  title: string;
  reason: WorkAssetLeftOut;
  availability?: "available" | "unavailable";
  lifecycle_state?: "active" | "archived";
  size_bytes?: number;
}): WorkAssetVersion {
  return {
    version_uuid: randomUUID(),
    artifact_id: overrides.artifact_id,
    version: overrides.version ?? 1,
    artifact_type_id: "io.test.document",
    schema_version: 1,
    owner_actor_id: "desktop",
    producer: UNINSTALLED_PRODUCER,
    content: { kind: "unavailable", reason: overrides.reason },
    content_digest: `sha256:${"a".repeat(64)}`,
    size_bytes: overrides.size_bytes ?? WORK_ASSET_VERSION_MAX_BYTES + 1,
    metadata: {},
    scope: "personal",
    origin: { kind: "pinned", subject: { kind: "doc", id: overrides.artifact_id }, revision: "1" },
    title: overrides.title,
    media_type: "video/mp4",
    trace: [],
    availability: overrides.availability ?? "available",
    lifecycle_state: overrides.lifecycle_state ?? "active",
    supersedes_version: null,
  };
}

test("restoring unavailable:// placeholders records unavailable_reason and never wedges personal outbound artifact sync", { timeout: 60_000 }, async t => {
  const f = personalSyncFixture(t);
  const [sourceHome, targetHome] = f.homes as [string, string];

  const available = jsonEntry({ artifact_id: "doc-available", title: "可同步正文", payload: { title: "可同步正文", content: "完整内容" } });
  const tooLarge = unavailableEntry({ artifact_id: "video-too-large", title: "超大视频", reason: "too_large", availability: "available" });
  const bundleFull = unavailableEntry({ artifact_id: "archive-bundle-full", title: "包满未带", reason: "bundle_full", availability: "available", size_bytes: 1024 });
  const missingBody = unavailableEntry({ artifact_id: "source-unavailable", title: "来源不可用", reason: "unavailable", availability: "unavailable", lifecycle_state: "archived", size_bytes: 256 });
  // Mixed-version line on the same artifact_id: v1 is library-kept (portable), v2 is a restored unavailable:// placeholder.
  const mixedV1 = jsonEntry({ artifact_id: "mixed-line", version: 1, title: "混合线第一版", payload: { title: "混合线第一版", content: "第一版正文" } });
  const mixedV2 = {
    ...unavailableEntry({ artifact_id: "mixed-line", version: 2, title: "混合线第二版", reason: "too_large", availability: "available" }),
    artifact_type_id: IMPORTED_DOCUMENT_TYPE,
    producer: ARTIFACT_PRODUCER,
  };

  const bundle: WorkAssetBundle = {
    format: WORK_ASSET_BUNDLE_FORMAT,
    version: WORK_ASSET_BUNDLE_VERSION,
    source_project_id: "source-project",
    title: "还原同步项目",
    sections: [],
    artifacts: [available, tooLarge, bundleFull, missingBody, mixedV1, mixedV2],
    dependencies: [
      { plugin_id: ARTIFACT_PRODUCER.plugin_id, credential_required: false },
      { plugin_id: UNINSTALLED_PRODUCER.plugin_id, credential_required: false },
      { plugin_id: UNINSTALLED_PRODUCER.plugin_id, credential_required: true },
    ],
  };

  const restored = await restoreWorkAssets(bundle, sourceHome);
  assert.equal(restored.restored, 6);

  // Replaying restoreWorkAssets is idempotent and preserves recorded unavailable_reason values.
  const replayed = await restoreWorkAssets(bundle, sourceHome);
  assert.equal(replayed.project_id, restored.project_id);
  assert.equal(replayed.restored, 6);

  const read = await readRestoredAssets(sourceHome, "source-project");
  const byUuid = new Map(read.artifacts.map(row => [row.version_uuid, row] as const));

  assert.equal(byUuid.get(available.version_uuid)?.availability, "available");
  assert.equal(byUuid.get(available.version_uuid)?.unavailable_reason, null);
  assert.equal(byUuid.get(available.version_uuid)?.content_ref, libraryBodyUuid(restored.project_id, available.version_uuid));

  for (const [entry, expectedReason, expectedState] of [
    [tooLarge, "too_large", "active"],
    [bundleFull, "bundle_full", "active"],
    [missingBody, "unavailable", "archived"],
    [mixedV2, "too_large", "active"],
  ] as const) {
    const row = byUuid.get(entry.version_uuid);
    assert.ok(row, entry.artifact_id);
    assert.equal(row.availability, "unavailable", entry.artifact_id);
    assert.equal(row.unavailable_reason, expectedReason, entry.artifact_id);
    assert.equal(row.lifecycle_state, expectedState, entry.artifact_id);
    assert.equal(row.content_ref, `unavailable://${entry.version_uuid}`, entry.artifact_id);
  }

  // Archiving a restored unavailable:// placeholder afterwards must also stay out of artifacts_replica_changes.
  const sourceProject = await withMolisWorkProjectCatalog({ homeDirectory: sourceHome }, catalog => catalog.getProject(restored.project_id));
  const sourceDb = new LocalProjectDatabase(sourceProject.database_path, { existingOnly: true });
  try {
    const stores = openProjectVersionStores(sourceDb);
    stores.artifacts.commands.archiveVersion({ project_id: restored.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, version_uuid: tooLarge.version_uuid });
    assert.equal(stores.artifacts.commands.keptVersionOwners(restored.project_id).length, 0, "restored placeholders are not owner-kept indexes");
    const queuedKeys = (sourceDb.db.prepare("SELECT DISTINCT key FROM artifacts_replica_changes ORDER BY key").all() as Array<{ key: string }>)
      .map(row => JSON.parse(row.key) as [string, string, string]);
    assert.deepEqual(queuedKeys, [
      [restored.project_id, "artifact", "doc-available"],
      [restored.project_id, "artifact", "mixed-line"],
    ], "only lines with portable library-kept versions enter artifacts_replica_changes");
  } finally {
    sourceDb.close();
  }

  // Sync outbound from sourceHome -> targetHome using the real PersonalSync engine and artifact registration.
  const targetProject = await withMolisWorkProjectCatalog({ homeDirectory: targetHome }, catalog =>
    catalog.ensureSyncedProject({ project_id: restored.project_id, display_name: bundle.title, actor_id: "alice" }, () => {}));

  const sourceReg = createPersonalArtifactRegistration(sourceHome, f.space.spaceId, "alice", () => {}, withMolisWorkProjectCatalog).registration;
  const targetReg = createPersonalArtifactRegistration(targetHome, f.space.spaceId, "alice", () => {}, withMolisWorkProjectCatalog).registration;
  const makeClient = (home: string, registration: typeof sourceReg) => new PersonalSync({
    home,
    spaceId: f.space.spaceId,
    endpoint: "https://sync.example.test",
    authority: { signal: new AbortController().signal, assertCurrent() {}, async accessToken() { return "synthetic"; } },
    registrations: [registration],
    fetch: f.transport,
  });

  const sender = makeClient(sourceHome, sourceReg);
  const receiver = makeClient(targetHome, targetReg);
  t.after(() => { sender.close(); receiver.close(); });

  await sender.save({ spaceId: f.space.spaceId, revision: 0, selections: [sourceReg.selection] });
  await sender.run();
  assert.equal(sender.status().error, null, "outbound personal artifact sync succeeds without wedging on unavailable:// placeholders");
  assert.deepEqual(sourceReg.withReplica(replica => replica.counts()), { pending: 0, conflicts: 0 });
  assert.equal(f.events.length, 2, "only the 2 lines with portable library-kept versions were uploaded");

  await receiver.run();
  assert.equal(receiver.status().error, null);

  // Target received doc-available and mixed-line v1 (never mixed-line v2 or the unavailable-only placeholders).
  const targetDb = new LocalProjectDatabase(targetProject.database_path, { existingOnly: true });
  try {
    const targetStores = openProjectVersionStores(targetDb);
    const receivedArtifacts = targetStores.artifacts.query.listArtifacts(restored.project_id);
    assert.deepEqual(receivedArtifacts.map(row => `${row.artifact_id}@${row.version}`).sort(), [
      "doc-available@1",
      "mixed-line@1",
    ]);
    // Archive mixed-line v1 on targetHome and sync back to sourceHome (which still holds mixed-line v2 unavailable:// locally).
    targetStores.artifacts.commands.archiveVersion({ project_id: restored.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, version_uuid: mixedV1.version_uuid });
  } finally {
    targetDb.close();
  }

  await receiver.run();
  assert.equal(receiver.status().error, null);
  await sender.run();
  assert.equal(sender.status().error, null, "mixed-line remote update applies cleanly alongside local unavailable:// placeholder");
  assert.deepEqual(sourceReg.withReplica(replica => replica.conflicts()), []);

  const afterSync = await readRestoredAssets(sourceHome, "source-project");
  assert.equal(afterSync.artifacts.find(row => row.version_uuid === mixedV1.version_uuid)?.lifecycle_state, "archived");
  assert.equal(afterSync.artifacts.find(row => row.version_uuid === mixedV2.version_uuid)?.unavailable_reason, "too_large");

  // Case A: a later library-kept v2 superseding a restored unavailable:// v1 has no portable root -> never enters
  // artifacts_replica_changes and never wedges sync.
  // Case B: on a line with portable v1 -> unavailable:// v2 -> portable v3 (supersedes_version: 2), sync projects
  // the self-contained portable closure [v1] without throwing "Superseded version missing" and stays unblocked.
  const caseA = unavailableEntry({ artifact_id: "superseded-root-unavailable", version: 1, title: "不可用根版", reason: "too_large" });
  const caseBV1 = jsonEntry({ artifact_id: "superseded-chain", version: 1, title: "链一", payload: { title: "链一", content: "第一版" } });
  const caseBV2 = {
    ...unavailableEntry({ artifact_id: "superseded-chain", version: 2, title: "链二不可用", reason: "too_large" }),
    artifact_type_id: IMPORTED_DOCUMENT_TYPE,
    producer: ARTIFACT_PRODUCER,
  };
  const caseABundle: WorkAssetBundle = {
    format: WORK_ASSET_BUNDLE_FORMAT,
    version: WORK_ASSET_BUNDLE_VERSION,
    source_project_id: "source-supersedes",
    title: "替代链项目",
    sections: [],
    artifacts: [{ ...caseA, artifact_type_id: IMPORTED_DOCUMENT_TYPE, producer: ARTIFACT_PRODUCER }, caseBV1, caseBV2],
    dependencies: [{ plugin_id: ARTIFACT_PRODUCER.plugin_id, credential_required: false }],
  };
  const chainRestored = await restoreWorkAssets(caseABundle, sourceHome);
  const chainProject = await withMolisWorkProjectCatalog({ homeDirectory: sourceHome }, catalog => catalog.getProject(chainRestored.project_id));
  const chainTarget = await withMolisWorkProjectCatalog({ homeDirectory: targetHome }, catalog =>
    catalog.ensureSyncedProject({ project_id: chainRestored.project_id, display_name: caseABundle.title, actor_id: "alice" }, () => {}));

  const assets = openAssetBlobStore(sourceHome);
  const caseAV2Uuid = randomUUID();
  const caseAV2Body = libraryBodyOf({ project_id: chainRestored.project_id, version_uuid: caseAV2Uuid, artifact_id: "superseded-root-unavailable" }, { title: "后续版", content: "依赖不可用根" });
  await assets.put(caseAV2Body.asset);
  const caseBV3Uuid = randomUUID();
  const caseBV3Body = libraryBodyOf({ project_id: chainRestored.project_id, version_uuid: caseBV3Uuid, artifact_id: "superseded-chain" }, { title: "链三", content: "依赖不可用中段" });
  await assets.put(caseBV3Body.asset);

  const chainDb = new LocalProjectDatabase(chainProject.database_path, { existingOnly: true });
  try {
    const stores = openProjectVersionStores(chainDb);
    stores.artifacts.commands.registerVersion({
      project_id: chainRestored.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, artifact_id: "superseded-root-unavailable",
      version: 2, version_uuid: caseAV2Uuid, artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version: 1,
      producer: ARTIFACT_PRODUCER, content: caseAV2Body.content,
      origin: { kind: "imported", file_name: "case-a-v2.md" }, title: "后续版", media_type: "text/markdown",
      supersedes_version: 1,
    });
    // Rewrite caseBV2's supersedes_version to 1 to exercise the v1 -> unavailable v2 -> portable v3 chain.
    chainDb.db.prepare("UPDATE artifact_versions SET supersedes_version = 1 WHERE artifact_id = 'superseded-chain' AND version = 2").run();
    stores.artifacts.commands.registerVersion({
      project_id: chainRestored.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, artifact_id: "superseded-chain",
      version: 3, version_uuid: caseBV3Uuid, artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version: 1,
      producer: ARTIFACT_PRODUCER, content: caseBV3Body.content,
      origin: { kind: "imported", file_name: "case-b-v3.md" }, title: "链三", media_type: "text/markdown",
      supersedes_version: 2,
    });
    const chainQueued = (chainDb.db.prepare("SELECT DISTINCT key FROM artifacts_replica_changes ORDER BY key").all() as Array<{ key: string }>)
      .map(row => JSON.parse(row.key) as [string, string, string]);
    assert.deepEqual(chainQueued, [[chainRestored.project_id, "artifact", "superseded-chain"]],
      "Case A (no portable root) must not enter artifacts_replica_changes");
  } finally {
    chainDb.close();
  }

  await sender.run();
  assert.equal(sender.status().error, null, "Case A & Case B outbound sync must not wedge with Superseded version missing");
  assert.deepEqual(sourceReg.withReplica(replica => replica.counts()), { pending: 0, conflicts: 0 });

  await receiver.run();
  assert.equal(receiver.status().error, null);
  const chainTargetDb = new LocalProjectDatabase(chainTarget.database_path, { existingOnly: true });
  try {
    const targetRows = openProjectVersionStores(chainTargetDb).artifacts.query.listArtifacts(chainRestored.project_id);
    assert.deepEqual(targetRows.map(row => `${row.artifact_id}@${row.version}`), ["superseded-chain@1"],
      "Case B syncs the self-contained portable closure [v1] and skips v2/v3");
    // Archiving v1 on targetHome and syncing back to sourceHome must apply cleanly alongside local v2/v3.
    openProjectVersionStores(chainTargetDb).artifacts.commands.archiveVersion({
      project_id: chainRestored.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, version_uuid: caseBV1.version_uuid,
    });
  } finally {
    chainTargetDb.close();
  }
  await receiver.run();
  assert.equal(receiver.status().error, null);
  await sender.run();
  assert.equal(sender.status().error, null, "Case B return sync applies cleanly without history-incomplete conflict");
  assert.deepEqual(sourceReg.withReplica(replica => replica.conflicts()), []);
});

test("installArtifactReplicationJournal seeds only portable library-kept lines, skipping unavailable:// placeholders", () => {
  const db = openTestSqlite(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec(`CREATE TABLE project_root (project_id TEXT PRIMARY KEY);
      CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL);
      CREATE TABLE marks (key TEXT NOT NULL);`);
    db.prepare("INSERT INTO project_root VALUES (?)").run("project-seed");
    createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);

    const artifacts = new ArtifactsModule({
      db: db as unknown as ArtifactsSqliteDatabase,
      now: () => "2026-12-19T00:00:00.000Z",
      appendEvent: event => Number(db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid),
      eventCursor: id => Number((db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM events WHERE project_id = ?").get(id) as { n: number }).n),
    });

    const keptUuid = randomUUID();
    const keptBody = libraryBodyOf({ project_id: "project-seed", version_uuid: keptUuid, artifact_id: "portable-line" }, { text: "body" });
    artifacts.commands.registerVersion({
      project_id: "project-seed", actor_id: "person", artifact_id: "portable-line", version: 1, version_uuid: keptUuid,
      artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version: 1, producer: ARTIFACT_PRODUCER,
      content: keptBody.content, origin: { kind: "imported", file_name: "a.md" }, title: "Portable", media_type: "text/markdown",
    });

    const placeholderUuid = randomUUID();
    artifacts.commands.registerVersion({
      project_id: "project-seed", actor_id: "person", artifact_id: "placeholder-line", version: 1, version_uuid: placeholderUuid,
      artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version: 1, producer: ARTIFACT_PRODUCER,
      content: { kind: "reference", content_ref: `unavailable://${placeholderUuid}`, digest: keptBody.content.digest, size_bytes: keptBody.content.size_bytes, available: false },
      origin: { kind: "imported", file_name: "b.md" }, title: "Placeholder", media_type: "text/markdown",
    });

    const seeded: Array<[string, string]> = [];
    installArtifactReplicationJournal(
      db as unknown as ArtifactsSqliteDatabase,
      key => `INSERT INTO marks (key) VALUES (${key});`,
      (projectId, artifactId) => { seeded.push([projectId, artifactId]); },
    );

    assert.deepEqual(seeded, [["project-seed", "portable-line"]]);
  } finally {
    db.close();
  }
});

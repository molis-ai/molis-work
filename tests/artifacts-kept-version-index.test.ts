import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ArtifactsModule, createArtifactsSchema, ownerLineId, type ArtifactEventInput, type ArtifactsModuleOptions, type ArtifactsSqliteDatabase } from "@molis-ai/molis-work-module-artifacts";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { withBody } from "./fixtures/artifacts.js";
import { keepLibraryVersion, libraryHome } from "./fixtures/library-versions.js";

const PROJECT = "project-kept";
const OWNER = "4f8f3e0e-1f7a-4c8e-9a43-0c6b9b1b2a10";
const TYPE = "a9c2b4f1-7d3e-4d0a-8b1c-2e5f6a7b8c9d";

function harness(versionMissed?: ArtifactsModuleOptions["versionMissed"]) {
  const db = openTestSqlite(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE project_root (project_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL, actor_id TEXT NOT NULL,
      type TEXT NOT NULL, object_type TEXT NOT NULL, object_id TEXT NOT NULL, reason TEXT NOT NULL, payload_json TEXT NOT NULL, at TEXT NOT NULL);`);
  db.prepare("INSERT INTO project_root VALUES (?, ?)").run(PROJECT, "2026-12-11T00:00:00.000Z");
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  const module = new ArtifactsModule({
    db: db as unknown as ArtifactsSqliteDatabase,
    appendEvent: (event: ArtifactEventInput) => Number(db.prepare(`INSERT INTO events (event_id, project_id, actor_id, type, object_type, object_id, reason, payload_json, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(event.eventId, event.projectId, event.actorId, event.type, event.objectType, event.objectId, event.reason,
      JSON.stringify(event.payload), event.at).lastInsertRowid),
    eventCursor: () => 0,
    ...(versionMissed ? { versionMissed } : {}),
  });
  return { db, module };
}

const kept = (objectId: string, ordinal: number, at = `2026-12-11T0${ordinal}:00:00.000Z`): PluginFixedVersion => ({
  version_uuid: randomUUID(), object_kind: "doc", object_id: objectId, ordinal, source_revision: String(ordinal), artifact_type_id: TYPE, schema_version: 1,
  title: `Doc ${ordinal}`, media_type: "application/json", sha256: "a".repeat(64), size: 10, fixed_at: at, fixed_by: "person", withdrawn_at: null, local_refs_json: null,
});
const owner = { plugin_id: OWNER, binding_signature: OWNER };

test("a version the library stores itself is named by what it is, so two devices that registered it apart agree on its UUID", async t => {
  // Each device keeps the body in its own Home; the version is named by the 成果库's own derivation from its line, number and content.
  const register = async (module: ArtifactsModule) => (await keepLibraryVersion(libraryHome(t), module, {
    project_id: PROJECT, actor_id: "person", artifact_id: "line-1", version: 1, artifact_type_id: TYPE, schema_version: 1,
    producer: { plugin_id: OWNER, binding_signature: OWNER }, payload: { text: "same" },
    origin: { kind: "imported", file_name: "a.md" }, title: "A", media_type: "text/markdown",
  })).artifact;
  const a = await register(harness().module), b = await register(harness().module);
  assert.equal(a.version_uuid, b.version_uuid);
  assert.match(a.version_uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
});

test("the index follows what the owner answers: adds what is missing, drops only what the owner no longer has, and reads by UUID", () => {
  const { module } = harness();
  const first = kept("doc-1", 1), second = kept("doc-1", 2), other = kept("doc-2", 1);
  assert.deepEqual(module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [first, second, other] }), { added: 3, removed: 0, skipped: 0 });
  const indexed = module.query.getArtifactVersion(PROJECT, { version_uuid: second.version_uuid });
  assert.equal(indexed?.artifact_id, ownerLineId(OWNER, "doc", "doc-1"));
  assert.equal(indexed?.version, 2);
  assert.equal(indexed?.content_kind, "reference");
  assert.equal(indexed?.payload, null, "the index keeps no content of its own");
  assert.deepEqual(module.commands.keptVersionOwners(PROJECT), [OWNER]);
  // The same answer again changes nothing.
  assert.deepEqual(module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [first, second, other] }), { added: 0, removed: 0, skipped: 0 });
  // The owner no longer has the second document (it moved away): only that line goes.
  assert.deepEqual(module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [first, second] }), { added: 0, removed: 1, skipped: 0 });
  assert.equal(module.query.getArtifactVersion(PROJECT, { version_uuid: other.version_uuid }), null);
});

test("an owner that cannot answer drops nothing: its versions stay listed, marked unavailable, and come back when it answers", () => {
  const { module } = harness();
  const version = kept("doc-1", 1);
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [version] });
  module.commands.reconcileOwnerVersions(PROJECT, owner, { unavailable: true, reason: "owner_unavailable" });
  const held = module.query.getArtifactVersion(PROJECT, { version_uuid: version.version_uuid });
  assert.equal(held?.availability, "unavailable");
  assert.equal(held?.unavailable_reason, "owner_unavailable");
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [version] });
  assert.equal(module.query.getArtifactVersion(PROJECT, { version_uuid: version.version_uuid })?.availability, "available");
});

test("two versions one number apart from two devices are each listed once, numbered the same way whatever order they arrive in", () => {
  const early = kept("doc-1", 2, "2026-12-11T01:00:00.000Z"), late = kept("doc-1", 2, "2026-12-11T02:00:00.000Z"), base = kept("doc-1", 1);
  const numbers = (versions: PluginFixedVersion[]) => {
    const { module } = harness();
    module.commands.reconcileOwnerVersions(PROJECT, owner, { versions });
    return [base, early, late].map(version => module.query.getArtifactVersion(PROJECT, { version_uuid: version.version_uuid })?.version);
  };
  assert.deepEqual(numbers([base, early, late]), [1, 2, 3]);
  assert.deepEqual(numbers([late, base, early]), [1, 2, 3]);
});

test("archiving a kept version in the library survives a rebuild", () => {
  const { module } = harness();
  const version = kept("doc-1", 1);
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [version] });
  module.commands.archiveVersion({ project_id: PROJECT, actor_id: "person", version_uuid: version.version_uuid });
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [version] });
  assert.equal(module.query.getArtifactVersion(PROJECT, { version_uuid: version.version_uuid })?.lifecycle_state, "archived");
});

test("renumbering keeps what the person archived, and each version can still be archived after its number changed hands", () => {
  const { module } = harness();
  const mine = kept("doc-1", 1, "2026-12-11T05:00:00.000Z");
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [mine] });
  module.commands.archiveVersion({ project_id: PROJECT, actor_id: "person", version_uuid: mine.version_uuid });
  // An earlier one arrives from another device and takes number 1.
  const earlier = kept("doc-1", 1, "2026-12-11T01:00:00.000Z");
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [earlier, { ...mine, ordinal: 2 }] });
  const at = (version_uuid: string) => { const row = module.query.getArtifactVersion(PROJECT, { version_uuid }); return [row?.version, row?.lifecycle_state, row?.archived_by]; };
  assert.deepEqual(at(mine.version_uuid), [2, "archived", "person"]);
  assert.deepEqual(at(earlier.version_uuid), [1, "active", null]);
  module.commands.archiveVersion({ project_id: PROJECT, actor_id: "person", version_uuid: earlier.version_uuid });
  assert.deepEqual(at(earlier.version_uuid), [1, "archived", "person"]);
});

test("a record the library cannot list is left out and counted; the owner's other versions are listed, and an unchanged answer writes nothing", () => {
  const { db, module } = harness();
  const good = kept("doc-1", 1), bad = { ...kept("doc-2", 1), media_type: "text/plain; charset=utf-8" }, dropped = { ...kept("doc-3", 1), schema_version: 7 };
  const answer = { versions: [good, bad, dropped] };
  assert.deepEqual(module.commands.reconcileOwnerVersions(PROJECT, owner, answer), { added: 2, removed: 0, skipped: 1 });
  assert.deepEqual(module.query.listArtifacts(PROJECT).map(row => row.version_uuid).sort(), [good.version_uuid, dropped.version_uuid].sort());
  const changes = () => Number((db.prepare("SELECT total_changes() AS n").get() as { n: number }).n), before = changes();
  module.commands.reconcileOwnerVersions(PROJECT, owner, answer);
  assert.equal(changes(), before);
});

test("a version the library stores itself keeps its number on an owner's line", async t => {
  const { module } = harness();
  const home = libraryHome(t);
  const version = kept("doc-1", 1);
  const stored = (await keepLibraryVersion(home, module, { project_id: PROJECT, actor_id: "person", artifact_id: ownerLineId(OWNER, "doc", "doc-1"), version: 1, artifact_type_id: TYPE, schema_version: 1,
    producer: owner, payload: { text: "restored" }, origin: { kind: "imported", file_name: "a.md" }, title: "A", media_type: "text/markdown" })).artifact;
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [version] });
  assert.deepEqual(withBody(home, module.query.getArtifactVersion(PROJECT, { version_uuid: stored.version_uuid }))?.payload, { text: "restored" });
  assert.equal(module.query.getArtifactVersion(PROJECT, { version_uuid: version.version_uuid })?.version, 2);
});

test("a version that was archived, moved away and came back can be archived again", () => {
  const { module } = harness();
  const version = kept("doc-1", 1);
  const archive = () => module.commands.archiveVersion({ project_id: PROJECT, actor_id: "person", version_uuid: version.version_uuid }).artifact.lifecycle_state;
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [version] });
  assert.equal(archive(), "archived");
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [] });
  module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [version] });
  assert.equal(module.query.getArtifactVersion(PROJECT, { version_uuid: version.version_uuid })?.lifecycle_state, "active");
  assert.equal(archive(), "archived");
});

test("a lookup asks the owners about a version it does not know or lists as unreadable, and about no other", () => {
  const asked: { listed: boolean }[] = [];
  let answer: PluginFixedVersion[] | null = null;
  const { module } = harness((_project, miss) => {
    asked.push({ listed: miss.listed });
    if (answer) module.commands.reconcileOwnerVersions(PROJECT, owner, { versions: answer });
    return answer !== null;
  });
  const version = kept("doc-1", 1), read = () => module.query.getArtifactVersion(PROJECT, { version_uuid: version.version_uuid })?.availability;
  assert.equal(read(), undefined);
  answer = [version];
  assert.equal(read(), "available");
  assert.equal(read(), "available");
  module.commands.reconcileOwnerVersions(PROJECT, owner, { unavailable: true, reason: "owner_unreadable" });
  assert.equal(read(), "available", "its owner answers again");
  assert.deepEqual(asked, [{ listed: false }, { listed: false }, { listed: true }]);
});

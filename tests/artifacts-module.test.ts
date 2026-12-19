import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorBody, actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import test from "node:test";

import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import * as artifactsPackage from "@molis-ai/molis-work-module-artifacts";
import {
  artifactContentDigest,
  ArtifactsModule,
  canonicalArtifactJson,
  createArtifactsSchema,
  ARTIFACTS_SCHEMA_SQL,
  type ArtifactEventInput,
  type ArtifactsSqliteDatabase,
} from "@molis-ai/molis-work-module-artifacts";
import type {
  ArtifactJsonValue,
  RecordProcessItemInput,
  RegisterArtifactVersionInput,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import { eventCursorOf, pinnedArtifact, withBody } from "./fixtures/artifacts.js";
import { keepLibraryVersion, libraryHome, type LibraryVersionInput } from "./fixtures/library-versions.js";

function createHarness(now?: () => string) {
  const db = openTestSqlite(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE project_root (
      project_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );
    CREATE TABLE events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      type TEXT NOT NULL,
      object_type TEXT NOT NULL,
      object_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      at TEXT NOT NULL
    );
  `);
  db.prepare(`
    INSERT INTO project_root (project_id, created_at)
    VALUES ('board-artifacts', '2026-09-02T00:00:00.000Z')
  `).run();
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  const cursorOfJournal = eventCursorOf(db);
  const cursorProjects: string[] = [];
  let tick = 0;
  const module = new ArtifactsModule({
    db: db as unknown as ArtifactsSqliteDatabase,
    now: now ?? (() => `2026-09-02T00:00:${String(tick++).padStart(2, "0")}.000Z`),
    appendEvent: (event: ArtifactEventInput) => Number(db.prepare(`
      INSERT INTO events (
        event_id, project_id, actor_id, type, object_type, object_id, reason, payload_json, at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.eventId,
      event.projectId,
      event.actorId,
      event.type,
      event.objectType,
      event.objectId,
      event.reason,
      JSON.stringify(event.payload),
      event.at,
    ).lastInsertRowid),
    eventCursor: (projectId: string) => {
      cursorProjects.push(projectId);
      return cursorOfJournal(projectId);
    },
  });
  return { db, module, cursorProjects };
}

// A 成果库 version is a reference to the body the 成果库 keeps (batch 111-3b): `payload` is that body, kept by `keepLibraryVersion`.
function registration(
  overrides: Partial<LibraryVersionInput> = {},
): LibraryVersionInput {
  return {
    project_id: "board-artifacts",
    artifact_id: "artifact-report",
    version: 1,
    actor_id: "user-a",
    artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2",
    schema_version: 1,
    producer: {
      plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4",
      binding_signature: "publisher-signature-a",
    },
    payload: {
      title: "Sprint report",
      custom: { score: 7, sections: ["summary", "risks"] },
    },
    metadata: { source: "plugin-private-shape" },
    ...pinnedArtifact("Sprint report"),
    ...overrides,
  };
}

// A process item keeps its content inline in its row: the same registration, its payload carried as inline content.
function processRegistration(overrides: Partial<LibraryVersionInput> = {}): RecordProcessItemInput {
  const { payload, ...rest } = registration(overrides);
  return { ...rest, content: { kind: "inline", payload: payload as ArtifactJsonValue } };
}

// The paging tests below write hundreds of 成果 and never read a body back, so the bodies are kept in memory, not in a Home's asset store.
function memoryBodies(): { put(asset: { asset_uuid: string; content: unknown }): Promise<void> } {
  const bodies = new Map<string, unknown>();
  return { async put(asset) { bodies.set(asset.asset_uuid, asset.content); } };
}

// I1-01: the owner raises the shared model and keeps the current exact code and HTTP category; a 成果库 write is awaited, so both a throw and
// a rejection count.
async function expectCode(operation: () => unknown, code: string): Promise<void> {
  await assert.rejects(async () => operation(), (error: unknown) =>
    error instanceof ActionError && error.code === code && error.kind === "invalid" && actionHttpStatus(error) === 400
    && actionErrorBody(error).code === code && actionErrorBody(error).error === error.message);
}

test("Artifacts Module owns exact id + version, opaque content, scope and producer binding", async t => {
  const { db, module } = createHarness();
  // The module's rows are in memory; the Home only holds the bodies the 成果库 keeps.
  const home = libraryHome(t);
  try {
    // W5-08-MOD-03/04: public version services retain replay and refusal behavior below.
    assert.equal("ArtifactsRepository" in artifactsPackage, false);
    for (const entry of [module, module.service, module.query, module.commands]) {
      assert.equal("repository" in entry, false);
    }
    const payload = registration().payload as ArtifactJsonValue;
    const expectedDigest = artifactContentDigest(canonicalArtifactJson(payload));
    const firstInput = registration({ expected_digest: expectedDigest });
    const first = await keepLibraryVersion(home, module, firstInput);
    assert.equal(first.replayed, false);
    assert.equal(first.artifact.scope, "personal");
    assert.equal(first.artifact.content_digest, expectedDigest);
    // The row is a reference to the body the 成果库 keeps; the body is the payload exactly as registered.
    assert.deepEqual([first.artifact.content_kind, first.artifact.payload], ["reference", null]);
    assert.deepEqual(withBody(home, first.artifact).payload, payload);
    assert.deepEqual(first.artifact.metadata, { source: "plugin-private-shape" });

    const replayed = await keepLibraryVersion(home, module, firstInput);
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.artifact.created_at, first.artifact.created_at);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM artifact_versions WHERE visibility = 'library'").get() as { count: number }).count, 1);

    const journalBeforeRefusals = db.prepare("SELECT * FROM events ORDER BY seq").all();
    await expectCode(
      () => keepLibraryVersion(home, module, registration({
        payload: { title: "conflicting overwrite" },
      })),
      // R4B-01: a conflicting version still leaves the prior bytes and revision intact.
      "artifacts.artifact.version_conflict",
    );
    await expectCode(
      () => keepLibraryVersion(home, module, registration({
        artifact_id: "artifact-bad-hash",
        expected_digest: `sha256:${"0".repeat(64)}`,
      })),
      "artifacts.artifact.hash_mismatch",
    );

    await expectCode(
      () => keepLibraryVersion(home, module, registration({
        version: 3,
        scope: "team_project",
        supersedes_version: 1,
      })),
      "artifacts.artifact.team_share_not_authorized",
    );
    // A 成果库 version never keeps its content inline (batch 111-3b): only a process item does.
    await expectCode(
      () => module.commands.registerVersion({ ...processRegistration({ artifact_id: "artifact-inline" }) } as never),
      "artifacts.artifact.content_invalid",
    );
    // I1-01: conflict, bad digest, unauthorized sharing and inline content leave the version and journal unchanged.
    assert.deepEqual(module.query.getArtifactVersion("board-artifacts", { version_uuid: first.artifact.version_uuid }), first.artifact);
    assert.equal(module.query.getLineVersion("board-artifacts", "artifact-bad-hash", 1), null);
    assert.equal(module.query.getLineVersion("board-artifacts", "artifact-inline", 1), null);
    assert.deepEqual(module.query.listArtifactVersions("board-artifacts", "artifact-report"), [first.artifact]);
    assert.deepEqual(db.prepare("SELECT * FROM events ORDER BY seq").all(), journalBeforeRefusals);
    const thirdInput = registration({
      version: 3,
      producer: {
        plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4",
        binding_signature: "publisher-signature-a",
      },
      payload: { result: { score: 9 }, extension: [1, 2, 3] },
      scope: "team_project",
      team_share_authorized: true,
      supersedes_version: 1,
    });
    const third = await keepLibraryVersion(home, module, thirdInput);
    assert.equal(third.artifact.version, 3);
    assert.equal(third.artifact.scope, "team_project");
    assert.equal(third.artifact.supersedes_version, 1);
    assert.deepEqual(module.query.listArtifactVersions("board-artifacts", "artifact-report")
      .map((item) => item.version), [1, 3]);

    await expectCode(
      () => keepLibraryVersion(home, module, registration({ version: 2 })),
      "artifacts.artifact.version_not_increasing",
    );
    await expectCode(
      () => keepLibraryVersion(home, module, registration({
        version: 4,
        actor_id: "user-b",
      })),
      "artifacts.artifact.not_owner",
    );
    await expectCode(
      () => keepLibraryVersion(home, module, registration({
        version: 4,
        producer: {
          plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4",
          binding_signature: "different-binding-signature",
        },
      })),
      "artifacts.artifact.producer_mismatch",
    );

    assert.deepEqual(
      module.query.consumptionCompatibility("board-artifacts", { version_uuid: third.artifact.version_uuid }, []),
      {
        artifact: { version_uuid: third.artifact.version_uuid },
        consumable: false,
        reason: "consumer_missing",
      },
    );
    assert.equal(module.query.consumptionCompatibility(
      "board-artifacts",
      { version_uuid: third.artifact.version_uuid },
      [{ artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1 }],
    ).consumable, true);

    await expectCode(
      () => module.commands.markUnavailable({
        project_id: "board-artifacts",
        version_uuid: third.artifact.version_uuid,
        actor_id: "user-b",
        reason: "blob missing",
      }),
      "artifacts.artifact.not_owner",
    );
    const unavailable = module.commands.markUnavailable({
      project_id: "board-artifacts",
      version_uuid: third.artifact.version_uuid,
      actor_id: "user-a",
      reason: "Blob adapter confirmed the object is missing",
    });
    assert.equal(unavailable.artifact.availability, "unavailable");
    assert.equal(module.query.consumptionCompatibility(
      "board-artifacts",
      { version_uuid: third.artifact.version_uuid },
      [{ artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1 }],
    ).reason, "artifact_unavailable");
    const replayAfterAvailabilityChange = await keepLibraryVersion(home, module, thirdInput);
    assert.equal(replayAfterAvailabilityChange.replayed, true);
    assert.equal(replayAfterAvailabilityChange.artifact.availability, "unavailable");

    const archived = module.commands.archiveVersion({
      project_id: "board-artifacts",
      version_uuid: first.artifact.version_uuid,
      actor_id: "user-a",
    });
    assert.equal(archived.artifact.lifecycle_state, "archived");
    assert.equal(module.query.consumptionCompatibility(
      "board-artifacts",
      { version_uuid: first.artifact.version_uuid },
      [{ artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1 }],
    ).reason, "artifact_archived");
  } finally {
    db.close();
  }
});

test("SUP-11 artifact registration keeps the producer's full title on the stored version", async t => {
  const { db, module } = createHarness();
  t.after(() => db.close());
  const home = libraryHome(t);
  await assert.rejects(keepLibraryVersion(home, module, registration({ title: " " })), {
    code: "artifacts.artifact.input_invalid", text_key: "workbench.artifacts.error.title-required", details: { path: "title" },
  });
  await assert.rejects(keepLibraryVersion(home, module, registration({ origin: { kind: "imported", file_name: "x".repeat(256) } })), {
    code: "artifacts.artifact.input_invalid", text_key: "workbench.artifacts.error.filename-limit", text_args: { max: 255 }, details: { path: "origin.file_name" },
  });
  const title = "Project history 📚 / ".repeat(32) + "Final review";
  const saved = await keepLibraryVersion(home, module, registration({ title }));
  assert.equal(saved.artifact.title, title);
  assert.equal(module.query.getArtifactVersion("board-artifacts", saved.artifact)?.title, title);
});

test("a replay reports the journal cursor the Host injected, for the project it was asked about", async t => {
  const { db, module, cursorProjects } = createHarness();
  const home = libraryHome(t);
  const unrelatedEvent = (name: string): number => Number(db.prepare(`
    INSERT INTO events (event_id, project_id, actor_id, type, object_type, object_id, reason, payload_json, at)
    VALUES (?, 'board-artifacts', 'user-a', 'unrelated.happened', 'unrelated', ?, 'another owner wrote this', '{}', '2026-09-02T01:00:00.000Z')
  `).run(`event:unrelated:${name}`, name).lastInsertRowid);
  try {
    const input = registration();
    const first = await keepLibraryVersion(home, module, input);
    assert.equal(first.replayed, false);
    assert.equal(cursorProjects.length, 0, "a first write reports the cursor appendEvent returned and reads none");

    // Registration replay: another owner's event lands after the version; the replay answers with the journal's cursor now.
    const afterRegistration = unrelatedEvent("after-registration");
    assert.ok(afterRegistration > first.observed_event_cursor);
    const registrationReplay = await keepLibraryVersion(home, module, input);
    assert.equal(registrationReplay.replayed, true);
    assert.equal(registrationReplay.observed_event_cursor, afterRegistration);
    assert.deepEqual(cursorProjects, ["board-artifacts"]);

    // Unavailable path: the first call appends its own event, the repeated one reports the injected cursor.
    const unavailable = module.commands.markUnavailable({
      project_id: "board-artifacts", version_uuid: first.artifact.version_uuid, actor_id: "user-a", reason: "blob missing",
    });
    assert.equal(unavailable.replayed, false);
    assert.ok(unavailable.observed_event_cursor > afterRegistration);
    const afterUnavailable = unrelatedEvent("after-unavailable");
    const unavailableReplay = module.commands.markUnavailable({
      project_id: "board-artifacts", version_uuid: first.artifact.version_uuid, actor_id: "user-a", reason: "blob missing",
    });
    assert.equal(unavailableReplay.replayed, true);
    assert.equal(unavailableReplay.observed_event_cursor, afterUnavailable);
    assert.deepEqual(cursorProjects, ["board-artifacts", "board-artifacts"]);

    // Archived path, the same way.
    const archived = module.commands.archiveVersion({
      project_id: "board-artifacts", version_uuid: first.artifact.version_uuid, actor_id: "user-a",
    });
    assert.equal(archived.replayed, false);
    assert.ok(archived.observed_event_cursor > afterUnavailable);
    const afterArchive = unrelatedEvent("after-archive");
    const archiveReplay = module.commands.archiveVersion({
      project_id: "board-artifacts", version_uuid: first.artifact.version_uuid, actor_id: "user-a",
    });
    assert.equal(archiveReplay.replayed, true);
    assert.equal(archiveReplay.observed_event_cursor, afterArchive);
    assert.deepEqual(cursorProjects, ["board-artifacts", "board-artifacts", "board-artifacts"]);
  } finally {
    db.close();
  }
});

test("Artifact reference digest mismatch is rollback-safe, and the owner schema creates only the current tables", async () => {
  const { db, module } = createHarness();
  // A registration that names its reference itself, with no body for the 成果库 to keep.
  const referenceRegistration = (content: RegisterArtifactVersionInput["content"]): RegisterArtifactVersionInput => {
    const { payload: _body, ...rest } = registration({ artifact_id: "artifact-blob" });
    return { ...rest, content };
  };
  try {
    await expectCode(
      () => module.commands.registerVersion(referenceRegistration({
        kind: "reference",
        content_ref: "blob://sha256/report",
        digest: `sha256:${"1".repeat(64)}`,
        observed_digest: `sha256:${"2".repeat(64)}`,
        size_bytes: 4096,
      })),
      "artifacts.artifact.hash_mismatch",
    );
    assert.equal(module.query.listArtifactVersions("board-artifacts", "artifact-blob").length, 0);
    const { artifact } = module.commands.registerVersion(referenceRegistration(
      { kind: "reference", content_ref: "unavailable://report", digest: `sha256:${"1".repeat(64)}`, size_bytes: 4096, available: false },
    ));
    const saved = module.query.getArtifactVersion("board-artifacts", artifact);
    assert.equal(saved?.availability, "unavailable");
    assert.equal(saved?.unavailable_reason, null);
  } finally {
    db.close();
  }

  const schemaDb = openTestSqlite(":memory:");
  try {
    schemaDb.exec(`
      CREATE TABLE project_root (
        project_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL
      );
    `);
    schemaDb.exec(ARTIFACTS_SCHEMA_SQL);
    // D2-01: the 成果库 (`visibility = 'library'`) and process items (`visibility = 'internal'`) share unified `artifacts` / `artifact_versions` tables.
    const tables = schemaDb.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN ('artifacts', 'artifact_versions', 'library_artifacts', 'library_artifact_versions', 'process_items', 'process_item_versions')
      ORDER BY name
    `).all().map((row) => (row as { name: string }).name);
    assert.deepEqual(tables, ["artifact_versions", "artifacts"]);
  } finally {
    schemaDb.close();
  }
});


test("D0264: filtered artifact pages retain later matches and stable ties without truncating complete callers", async () => {
  const { db, module } = createHarness(() => "2026-11-08T00:00:00.000Z");
  const bodies = memoryBodies();
  try {
    for (let n = 0; n < 405; n++) await keepLibraryVersion(bodies, module, registration({ artifact_id: `page-${String(n).padStart(3, "0")}`, artifact_type_id: n % 2 ? "f64208a8-629a-4b23-84e8-8ac6d9331bfc" : "d91a8c21-a846-4afb-8463-25cf375569c2" }));
    const filter = { artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1, lifecycle_state: "active" as const };
    const first = module.query.listArtifacts("board-artifacts", { ...filter, limit: 200, offset: 0 });
    const next = module.query.listArtifacts("board-artifacts", { ...filter, limit: 200, offset: 200 });
    assert.deepEqual([first.length, next.length], [200, 3]);
    assert.equal(new Set([...first, ...next].map(item => item.artifact_id)).size, 203);
    assert.ok([...first, ...next].every(item => item.artifact_type_id === filter.artifact_type_id && item.schema_version === 1 && item.lifecycle_state === "active"));
    assert.equal(module.query.listArtifacts("board-artifacts", filter).length, 203, "owner-maintenance traversal follows the complete filtered result");
    assert.equal(module.query.listArtifacts("board-artifacts", { ...filter, limit: 999, offset: 0 }).length, 200, "the SQL page is bounded even for a larger requested size");
    assert.deepEqual(module.query.listArtifacts("another-project", { ...filter, limit: 200, offset: 0 }), []);
    assert.deepEqual(module.query.listArtifacts("board-artifacts", { ...filter, schema_version: 2, limit: 200, offset: 0 }), []);
  } finally { db.close(); }
});


test("D0264 listConsumable reads bounded declared pages and keeps same-line UUIDs independent without loading rejected bodies", async t => {
  const { db, module } = createHarness(() => "2026-11-08T00:00:00.000Z");
  const bodies = memoryBodies();
  try {
    const process = new artifactsPackage.ProcessItemsModule({ db, appendEvent: () => 0, eventCursor: () => 0 });
    for (let n = 0; n < 405; n++) await keepLibraryVersion(bodies, module, registration({ artifact_id: `unrelated-${n}`, artifact_type_id: "586543a2-1f9a-44a6-bf72-9f0bcd767a36", payload: { content: "unselected body".repeat(100) } }));
    for (let n = 0; n < 205; n++) {
      await keepLibraryVersion(bodies, module, registration({ artifact_id: `wanted-artifact-${n}` }));
      process.commands.registerVersion(processRegistration({ artifact_id: `wanted-process-${n}` }));
    }
    const { artifact: shadowed } = await keepLibraryVersion(bodies, module, registration({ artifact_id: "shadowed", artifact_type_id: "586543a2-1f9a-44a6-bf72-9f0bcd767a36" }));
    assert.throws(() => process.commands.registerVersion(processRegistration({ artifact_id: "shadowed", version_uuid: shadowed.version_uuid })),
      /UNIQUE constraint failed: artifact_versions.version_uuid/);
    process.commands.registerVersion(processRegistration({ artifact_id: "foreign-personal", actor_id: "someone-else" }));
    let loaded = 0, bodiesByReference = 0;
    for (const query of [module.query, process.query]) {
      const list = query.listArtifacts.bind(query);
      t.mock.method(query, "listArtifacts", (projectId: Parameters<typeof list>[0], filter?: Parameters<typeof list>[1]) => { assert.ok(filter?.limit && filter.limit <= 200); const page = list(projectId, filter); loaded += page.length; return page; });
      const get = query.getArtifactVersion.bind(query);
      t.mock.method(query, "getArtifactVersion", (...args: Parameters<typeof get>) => { bodiesByReference++; return get(...args); });
    }
    const manifest = { plugin_uuid: "7d94b64d-2cd3-4793-935f-8105c89e4556", name: "Reader",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local" as const, entrypoint: "./index.js" }],
      permissions: [{ permission: "artifact:read", reason: "Read selected versions" }], capabilities: { provides: [] }, ui: { contributions: [] },
      artifacts: { produces: [], consumes: [{ artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1 }] }, process_items: { produces: [], consumes: [{ artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1 }] } };
    const operations = artifactsPackage.createPluginArtifactOperations({ api: module, process, manifest, project_id: "board-artifacts", actor_id: "user-a", authorize() {}, assertCallerCurrent() {}, assertInput: assertActionInput });
    const listed = operations.client.listConsumable();
    assert.deepEqual([listed.filter(item => item.kind === "artifact").length, listed.filter(item => item.kind === "process_item").length], [205, 205]);
    assert.ok(!listed.some(item => item.artifact_id === "shadowed" || item.artifact_id === "foreign-personal"));
    const { artifact: distinct } = process.commands.registerVersion(processRegistration({ artifact_id: "shadowed" }));
    assert.notEqual(distinct.version_uuid, shadowed.version_uuid);
    assert.ok(loaded <= 420, "unrelated and foreign-personal content never enters the list's pages");
    assert.equal(bodiesByReference, 0, "compatibility and listing do not re-read content per candidate");
    loaded = 0;
    const withSameLine = operations.client.listConsumable();
    assert.ok(loaded <= 420);
    assert.equal(bodiesByReference, 0);
    assert.equal(withSameLine.length, 411);
    assert.deepEqual(withSameLine.filter(row => row.artifact_id === "shadowed").map(row => row.version_uuid), [distinct.version_uuid]);
    assert.deepEqual(module.query.existingReferences("board-artifacts", [{ version_uuid: shadowed.version_uuid }, { version_uuid: crypto.randomUUID() }]), [{ version_uuid: shadowed.version_uuid }]);
    assert.deepEqual(module.query.existingReferences("other-project", [{ version_uuid: shadowed.version_uuid }]), []);
    assert.throws(() => module.query.existingReferences("board-artifacts", Array.from({ length: 201 }, () => ({ version_uuid: shadowed.version_uuid }))), { code: "artifacts.artifact.input_invalid" });
  } finally { db.close(); }
});

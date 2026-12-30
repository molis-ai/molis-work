import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ArtifactsModule, createArtifactsSchema, ProcessItemsModule, type ArtifactsSqliteDatabase, ARTIFACTS_PROVIDER_ID, ARTIFACT_ACTIONS } from "@molis-ai/molis-work-module-artifacts";
import type { ArtifactJsonValue } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { artifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ARTIFACT_ACTION_PERMISSIONS, artifactsActions, createArtifactActionHandlers, importArtifactDocument, type ArtifactImportResult } from "@molis-ai/molis-work-module-artifacts";
import { installProducers } from "./fixtures/installed-producers.js";
import { LocalProjectDatabase, openProjectVersionStores, versionBodyContent, type ProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { eventCursorOf, libraryAssets, pinnedArtifact } from "./fixtures/artifacts.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { keepLibraryVersion, type LibraryCommands, type LibraryVersionInput } from "./fixtures/library-versions.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
// Who a personal 成果 belongs to (specs/artifact-positioning, 2026-10-07): in a Home it is the person, whoever produced it.
// The producing workflow, Agent or MCP client is provenance in `created_by`.
const person = LOCAL_PERSON_ACTOR_ID;
const producer = { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4", plugin_version: "1.0.0" };
// Where these 成果 keep their bodies (batch 111-3b): every 成果 is a reference to the body the 成果库 keeps in the Home's asset store.
const assetHome = mkdtempSync(join(tmpdir(), "molis-artifact-owner-"));
after(() => rmSync(assetHome, { recursive: true, force: true }));
const keep = async (library: LibraryCommands, input: LibraryVersionInput) => keepLibraryVersion(assetHome, library, input);

function harness() {
  const db = openTestSqlite(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('p'); CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL);");
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  const append = (event: { projectId: string }) => Number(db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid);
  const open = (homeOwner?: string) => new ArtifactsModule({ db: db as unknown as ArtifactsSqliteDatabase, appendEvent: append, eventCursor: eventCursorOf(db), ...(homeOwner ? { homeOwner } : {}) });
  const registration = (actor: string, version: number, extra: Partial<LibraryVersionInput> = {}): LibraryVersionInput => ({
    project_id: "p", actor_id: actor, artifact_id: "report", version, artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1, producer,
    payload: { text: `version ${version} by ${actor}` }, ...pinnedArtifact("Report"), ...extra });
  const stored = () => db.prepare("SELECT owner_actor_id FROM artifacts WHERE artifact_id = 'report' AND visibility = 'library'").all() as Array<{ owner_actor_id: string }>;
  return { db, open, registration, stored };
}
const codeOf = async (action: () => unknown) => { try { await action(); } catch (error) { return (error as { code?: string }).code; } return undefined; };

test("in a Home every personal 成果 belongs to the person whoever produced it, and the producer stays in created_by", async () => {
  const h = harness(), artifacts = h.open(person);
  const first = await keep(artifacts, h.registration("workflow-events", 1));
  assert.deepEqual([first.artifact.owner_actor_id, first.artifact.created_by], [person, "workflow-events"]);
  // The person continues the line a workflow started; so does an MCP client; none is locked out of it.
  const second = await keep(artifacts, h.registration(person, 2));
  const third = await keep(artifacts, h.registration("claude-code", 3));
  assert.deepEqual([second.artifact.created_by, third.artifact.created_by], [person, "claude-code"]);
  const versions = artifacts.query.listArtifactVersions("p", "report");
  assert.deepEqual(versions.map(version => version.owner_actor_id), [person, person, person]);
  assert.deepEqual(h.stored(), [{ owner_actor_id: person }], "one identity, written once, owned by the person");
  // Registering the same version again is still an idempotent replay for its producer.
  assert.equal((await keep(artifacts, h.registration("claude-code", 3))).replayed, true);
});

test("a 成果 may name its owner apart from its producer, but in a Home only the person", async () => {
  const h = harness(), home = h.open(person);
  const named = await keep(home, h.registration("workflow-events", 1, { owner_actor_id: person }));
  assert.deepEqual([named.artifact.owner_actor_id, named.artifact.created_by], [person, "workflow-events"]);
  assert.equal(await codeOf(() => keep(home, h.registration("workflow-events", 2, { owner_actor_id: "workflow-events" }))), "artifacts.artifact.owner_invalid");
  assert.equal(await codeOf(() => keep(home, h.registration(person, 2, { owner_actor_id: " " }))), "artifacts.artifact.input_invalid");
  assert.equal(home.query.listArtifactVersions("p", "report").length, 1, "a refused registration writes nothing");

  // Without a Home owner the named owner is honoured, and another one cannot add versions to the line.
  const plain = harness(), artifacts = plain.open();
  const first = await keep(artifacts, plain.registration("agent", 1, { owner_actor_id: "the-owner" }));
  assert.deepEqual([first.artifact.owner_actor_id, first.artifact.created_by], ["the-owner", "agent"]);
  assert.equal((await keep(artifacts, plain.registration("workflow", 2, { owner_actor_id: "the-owner" }))).artifact.version, 2);
  assert.equal(await codeOf(() => keep(artifacts, plain.registration("the-owner", 3, { owner_actor_id: "someone-else" }))), "artifacts.artifact.not_owner");
  assert.equal(await codeOf(() => keep(artifacts, plain.registration("agent", 3))), "artifacts.artifact.not_owner", "the producer alone is not the owner");
});

test("an identity written before the Home named its owner is read as the person's: writable by them, nothing rewritten", async () => {
  const h = harness();
  // Written the old way: the owner is whoever registered it.
  const { version_uuid } = (await keep(h.open(), h.registration("workflow-events", 1))).artifact;
  assert.deepEqual(h.stored(), [{ owner_actor_id: "workflow-events" }]);

  const artifacts = h.open(person);
  assert.equal(artifacts.query.getArtifactVersion("p", { version_uuid })!.owner_actor_id, person);
  assert.equal(artifacts.query.latestArtifactVersion("p", "report")!.created_by, "workflow-events");
  assert.deepEqual(artifacts.query.listArtifacts("p").map(version => version.owner_actor_id), [person]);

  const next = await keep(artifacts, h.registration(person, 2, { owner_actor_id: person }));
  assert.deepEqual([next.artifact.owner_actor_id, next.artifact.created_by, next.artifact.supersedes_version], [person, person, null]);
  // The person also manages its state; the stored identity is untouched (no migration).
  assert.equal(artifacts.commands.archiveVersion({ project_id: "p", version_uuid, actor_id: person }).artifact.lifecycle_state, "archived");
  assert.deepEqual(h.stored(), [{ owner_actor_id: "workflow-events" }]);
  // Without a Home owner the same rows still read as the producer's own.
  assert.equal(h.open().query.getArtifactVersion("p", { version_uuid })!.owner_actor_id, "workflow-events");
});

test("process items stay with their producer, whoever the Home belongs to", async () => {
  const h = harness();
  const items = new ProcessItemsModule({ db: h.db as unknown as ArtifactsSqliteDatabase, appendEvent: event => Number(h.db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid), eventCursor: eventCursorOf(h.db) });
  // A process item keeps its content inline in its row.
  const { origin: _origin, title: _title, media_type: _mediaType, payload, ...fields } = h.registration("shelf", 1, { artifact_id: "item", artifact_type_id: "fd845efb-31fa-43ae-8293-afa9bcd67ee1" });
  const item = { ...fields, content: { kind: "inline" as const, payload: payload as ArtifactJsonValue } };
  assert.equal(items.commands.registerVersion(item).artifact.owner_actor_id, "shelf", "an exchange item belongs to the plugin that produced it");
  assert.equal(await codeOf(() => items.commands.registerVersion({ ...item, actor_id: person, version: 2 })), "artifacts.artifact.not_owner");
});

// Re-importing a document: the same source is one line of snapshots, so the person's re-import goes on after a workflow's.
const importPorts = (artifacts: ArtifactsModule | ProjectVersionStores["artifacts"], actorId: string, content: () => string) => ({
  projectId: "p", actorId, ownerActorId: person, routePrefix: "/projects/p", artifacts: artifacts as ArtifactsModule, assets: libraryAssets(assetHome),
  readHtml: () => ({ title: "", content: "" }),
  externalSources: ["notion"],
  readExternal: async () => ({ source: "notion" as const, source_id: "notion-page-1", source_url: "https://notion.so/x", title: "Roadmap", content: content(), format: "markdown" as const, warnings: [], connection_id: "c1" }) });

test("a document a workflow imported can be re-imported by the person after the source changed, and the other way round", async () => {
  const h = harness(), artifacts = h.open(person);
  let content = "first draft";
  const input = { source: "notion", url: "https://notion.so/x" };
  const first = await importArtifactDocument(input, importPorts(artifacts, "workflow-events", () => content));
  assert.equal(first.version, 1);
  content = "second draft (source edited)";
  const second = await importArtifactDocument(input, importPorts(artifacts, person, () => content));
  assert.deepEqual([second.artifact_id, second.version, second.reused], [first.artifact_id, 2, false]);
  content = "third draft";
  const third = await importArtifactDocument(input, importPorts(artifacts, "claude-code", () => content));
  assert.equal(third.version, 3);
  const versions = artifacts.query.listArtifactVersions("p", first.artifact_id);
  assert.deepEqual(versions.map(version => [version.owner_actor_id, version.created_by]), [[person, "workflow-events"], [person, person], [person, "claude-code"]]);
  assert.deepEqual(h.db.prepare("SELECT owner_actor_id FROM artifacts WHERE artifact_id = ? AND visibility = 'library'").all(first.artifact_id), [{ owner_actor_id: person }]);
});

test("an import is taken back by the person while it is the newest version and nothing links to it", async () => {
  const h = harness(), artifacts = h.open(person), at = { actor_id: person, scope: { kind: "personal" as const, id: "p" } };
  createContextLedgerSchema(h.db as unknown as Parameters<typeof createContextLedgerSchema>[0]);
  const ledger = createContextLedger(h.db as unknown as Parameters<typeof createContextLedger>[0], { authorize: () => true });
  let content = "first draft";
  const actions = new ActionService();
  actions.registerProvider({ provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: "成果", kind: "plugin", project_id: "p" }, definitions: ARTIFACT_ACTIONS,
    handlers: createArtifactActionHandlers({ projectId: "p", artifacts, ledger: ledger.query, importSources: () => ({}),
      importDocument: input => importArtifactDocument(input, importPorts(artifacts, "assistant", () => content)), openProjectReference: async () => { throw new Error("n/a"); } }) });
  const caller = { actor_id: person, audience: "user" as const, principal: simulatedPrincipal("user", person), project_id: "p", permissions: ARTIFACT_ACTION_PERMISSIONS };
  const run = async () => await actions.invoke(caller, artifactsActions.importExternal, { source: "notion", url: "https://notion.so/x" }) as ArtifactImportResult;
  const discard = (version_uuid: string) => actions.invoke(caller, artifactsActions.discardImport, { version_uuid });
  const state = (version_uuid: string) => artifacts.query.getArtifactVersion("p", { version_uuid })!.lifecycle_state;

  const first = await run();
  assert.deepEqual([first.made_version_uuid, (await run()).made_version_uuid], [first.version_uuid, undefined], "an import that reused a version made none");
  await discard(first.version_uuid);
  assert.equal(state(first.version_uuid), "archived");
  const again = await run();
  assert.notEqual(again.made_version_uuid, undefined, "the same document can be imported again");
  content = "second draft";
  const newest = await run();
  await assert.rejects(discard(again.version_uuid), { code: "artifacts.import_changed" });
  ledger.commands.put(at, { key: "goal.input:G1", type: "goal.input", cause: "reason", source: { module: "plugins", plugin_id: "goals", object_type: "goal", id: "G1", version: null, scope: at.scope },
    target: { module: "artifacts", id: newest.version_uuid, version: null, scope: at.scope } });
  await assert.rejects(discard(newest.version_uuid), { code: "artifacts.import_changed" });
  assert.deepEqual([state(again.version_uuid), state(newest.version_uuid)], ["active", "active"]);
});

test("a document imported before the Home named its owner is re-imported by the person", async () => {
  const h = harness();
  let content = "first draft";
  const input = { source: "notion", url: "https://notion.so/x" };
  // The import of the old release: its owner is the workflow that ran it.
  const old = await importArtifactDocument(input, { ...importPorts(h.open(), "workflow-events", () => content), ownerActorId: "workflow-events" });
  assert.deepEqual(h.db.prepare("SELECT owner_actor_id FROM artifacts WHERE artifact_id = ? AND visibility = 'library'").all(old.artifact_id), [{ owner_actor_id: "workflow-events" }]);
  content = "second draft (source edited)";
  const again = await importArtifactDocument(input, importPorts(h.open(person), person, () => content));
  assert.deepEqual([again.artifact_id, again.version, again.reused], [old.artifact_id, 2, false]);
});

test("a real Home's coordinator reads the person as the owner of every personal 成果", async () => {
  const storage = new LocalProjectDatabase(":memory:"), project = new GoalProjectApplication(storage), library = openProjectVersionStores(storage);
  installProducers(storage.db, { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4", artifact_types: ["d91a8c21-a846-4afb-8463-25cf375569c2"] });
  project.initializeBoard({ project_id: "p", actor_id: person, idempotency_key: "p" });
  try {
    const registration = (actor: string, version: number): LibraryVersionInput => ({ project_id: "p", actor_id: actor, artifact_id: "report", version,
      artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1, producer, payload: { version }, ...pinnedArtifact("Report") });
    await keep(library.artifacts, registration("workflow-events", 1));
    await keep(library.artifacts, registration("claude-code", 2));
    await keep(library.artifacts, registration(person, 3));
    assert.deepEqual(library.artifacts.query.listArtifactVersions("p", "report").map(version => [version.owner_actor_id, version.created_by]),
      [[person, "workflow-events"], [person, "claude-code"], [person, person]]);
  } finally { storage.close(); }
});

test("subject.read, read and export answer the same for every actor of the Home: the person's versions and the workflow's are both readable", async t => {
  const h = harness();
  createContextLedgerSchema(h.db as unknown as Parameters<typeof createContextLedgerSchema>[0]);
  const artifacts = h.open(person);
  const note = (actor: string, id: string, text: string) => keep(artifacts, { ...h.registration(actor, 1, { artifact_id: id, artifact_type_id: "io.molis.work.document", title: id }),
    payload: { content: text, format: "markdown" }, origin: { kind: "imported", file_name: `${id}.md` } });
  const notes = [await note(person, "person-notes", "the person's private notes"),
    await note("workflow-events", "workflow-import", "imported by a workflow")];
  const ledger = createContextLedger(h.db as unknown as Parameters<typeof createContextLedger>[0], { authorize: access => access.scope.kind === "personal" && access.scope.id === "p" });
  const { database, close } = memoryPermissionDatabase();
  t.after(close);
  const permissions = createPermissionService({ database, invalidations: () => () => {}, callEnded: () => () => {},
    host: { enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false } });
  const reader = { homeDirectory: assetHome, permissions: () => permissions };
  const actions = new ActionService();
  actions.registerProvider({ provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: "成果", kind: "plugin", project_id: "p" },
    definitions: ARTIFACT_ACTIONS,
    handlers: createArtifactActionHandlers({ projectId: "p", artifacts, ledger: ledger.query, importSources: () => ({}),
      // The bodies the 成果库 keeps, read for the caller through the Host's one asset reader, as the Host wires it.
      keptContent: (artifact, reading, read) => versionBodyContent(reader, reading, artifact, read),
      importDocument: async () => { throw new Error("read-only fixture"); }, openProjectReference: async () => { throw new Error("must not fetch a file") } }) });
  const caller = (actor_id: string, audience: "user" | "mcp" | "workflow") => ({ actor_id, audience, principal: simulatedPrincipal(audience, actor_id), project_id: "p", permissions: ["artifacts:read"] });
  for (const who of [caller("claude-code", "mcp"), caller("workflow-events", "workflow"), caller(person, "user")]) {
    for (const { artifact: { artifact_id: id, version_uuid } } of notes) {
      const reference = { version_uuid };
      const subject = await actions.invoke(who, artifactsActions.subject, { subject_id: artifactSubjectId(reference) }) as { title: string };
      assert.equal(subject.title, id, `${who.actor_id} reads ${id} by subject`);
      const read = await actions.invoke(who, artifactsActions.read, { reference }) as { selected: { owner_actor_id: string } };
      assert.equal(read.selected.owner_actor_id, person, `${who.actor_id} reads ${id}`);
      assert.ok(await actions.invoke(who, artifactsActions.export, { reference }), `${who.actor_id} exports ${id}`);
    }
  }
});

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { defineSearchEntriesAction, defineSubjectContextAction, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ArtifactsModule, createArtifactsSchema, libraryBodyUuid, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, ARTIFACT_ACTIONS } from "@molis-ai/molis-work-module-artifacts";
import { createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { createArtifactActionHandlers } from "@molis-ai/molis-work-module-artifacts";
import { SearchService, openTextSearchIndex } from "@molis-ai/molis-work-service-search";
import { versionBodyContent } from "@molis-ai/molis-work-app-local-host";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { eventCursorOf, pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";

// A version the owner lists in search but cannot hand over as text (it names a body the store does not hold): the artifacts subject reader
// refuses it with `actions.subject_unavailable`, the same code it uses for a version that is gone.
const projectId = "artifact-search-project";
const person: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifacts:read", "search:read"] };

async function fixture(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "search-artifact-open-"));
  const db = openTestSqlite(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('artifact-search-project'); CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL);");
  createArtifactsSchema(db);
  createContextLedgerSchema(db);
  const artifacts = new ArtifactsModule({ db, now: () => "2026-10-07T00:00:00.000Z",
    appendEvent: event => Number(db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid), eventCursor: eventCursorOf(db) });
  const ledger = createContextLedger(db, { authorize: () => true });
  // The 成果库 keeps its bodies in the Home (batch 111-3b), read for the caller through the Host's one asset reader, as the Host wires it.
  const { database, close } = memoryPermissionDatabase();
  const permissions = createPermissionService({ database, invalidations: () => () => {}, callEnded: () => () => {},
    host: { enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false } });
  const reader = { homeDirectory: home, permissions: () => permissions };
  const actions = new ActionService();
  actions.registerProvider({
    provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: ARTIFACTS_PROVIDER_TITLE, kind: "plugin", project_id: projectId },
    definitions: ARTIFACT_ACTIONS,
    handlers: createArtifactActionHandlers({ projectId, artifacts, ledger: ledger.query, importSources: () => ({}),
      keptContent: (artifact, reading, read) => versionBodyContent(reader, reading, artifact, read),
      importDocument: async () => { throw new Error("read-only fixture"); }, openProjectReference: async () => { throw new Error("must not fetch a file"); } }),
  });
  let now = 1_000_000;
  const index = openTextSearchIndex({ homeDirectory: home });
  const search = new SearchService({ index, clock: () => now, budgetMs: 5_000, refreshDelayMs: 5, indexer: async () => ({ client: actions, caller: person }) });
  t.after(async () => { await search.close(); index.close(); db.close(); close(); await rm(home, { recursive: true, force: true }); });
  const line = (artifactId: string, title: string) => ({
    project_id: projectId, actor_id: person.actor_id, artifact_id: artifactId, version: 1, artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", schema_version: 1,
    producer: { plugin_id: "6585578e-2fe1-4d62-923e-0d5a179a6f5a", binding_signature: "binding" }, ...pinnedArtifact(title),
  });
  // A version whose body the 成果库 keeps in the Home.
  const publish = async (artifactId: string, title: string, payload: unknown) => (await keepLibraryVersion(home, artifacts, { ...line(artifactId, title), payload })).artifact;
  // A version that names its body as given, whether or not the store holds it.
  const register = (artifactId: string, title: string, content: Parameters<typeof artifacts.commands.registerVersion>[0]["content"], version_uuid: string) =>
    artifacts.commands.registerVersion({ ...line(artifactId, title), content, version_uuid }).artifact;
  return { actions, search, artifacts, publish, register, tick: (ms: number) => { now += ms; } };
}

test("search.open on an Artifact version whose body cannot be read is unavailable, not deleted, and the version stays searchable", async t => {
  const f = await fixture(t);
  await f.publish("budget-text", "季度预算 正文", { title: "季度预算 正文", content: "成本控制在六十万以内" });
  const kept = crypto.randomUUID();
  const file = f.register("budget-file", "季度预算 文件", { kind: "reference", content_ref: libraryBodyUuid(projectId, kept), digest: `sha256:${"a".repeat(64)}`, size_bytes: 5 }, kept);
  const caller = { client: f.actions, caller: person };
  const first = await f.search.query(caller, { query: "季度预算" });
  assert.equal(first.hits.length, 2, "both versions are listed by the owner");
  const hit = first.hits.find(candidate => candidate.title === "季度预算 文件")!;
  const opened = await f.search.open(caller, { hit_id: hit.hit_id });
  assert.equal(opened.state, "unavailable", "the owner still lists it; its reader only cannot give text");
  const text = await f.search.open(caller, { hit_id: first.hits.find(candidate => candidate.title === "季度预算 正文")!.hit_id });
  assert.equal(text.state, "ok");
  f.tick(60_000);
  const later = await f.search.query(caller, { query: "季度预算" });
  assert.equal(later.hits.length, 2, "an unreadable version is not evicted from the shared index");
  assert.equal(later.status, "complete");
  // Preserving collection_revision on a pending doc keeps healthy siblings visible in indexedCatalog() instead of marking the plugin unsettled.
  const catalogView = await f.search.indexedCatalog(caller);
  assert.deepEqual(catalogView.unsettled(), [], "a single unreadable version must not drop the whole source into unsettled()");
  const catalogEntries = catalogView.catalog(projectId).entries;
  assert.ok(catalogEntries.some(entry => entry.title === "季度预算 正文"), "healthy sibling remains visible in catalog()");
  // Withdrawn by its owner, the same version leaves the listing, and opening it then says so.
  f.artifacts.commands.archiveVersion({ project_id: projectId, version_uuid: file.version_uuid, actor_id: person.actor_id });
  assert.equal((await f.search.open(caller, { hit_id: hit.hit_id })).state, "missing");
  assert.deepEqual((await f.search.query(caller, { query: "季度预算" })).hits.map(candidate => candidate.title), ["季度预算 正文"]);
});

test("search pending-doc retry backs off within RETRY_MS and recovers full context once readable", async t => {
  const home = await mkdtemp(join(tmpdir(), "search-pending-backoff-"));
  const index = openTextSearchIndex({ homeDirectory: home });
  let now = 1_000_000, lists = 0, brokenReads = 0, brokenReadable = false;
  const actions = new ActionService();
  const listDef = defineSearchEntriesAction("notes.search.entries", [{ kind: "note", title: "Note", surface: "notes" }], "Notes", []);
  const readDef = defineSubjectContextAction("notes.subject.read", "note", "Note", []);
  actions.registerProvider({
    provider: { provider_id: "notes", plugin_id: "notes", title: "Notes", kind: "plugin", project_id: projectId },
    definitions: [
      { ...listDef, action: { ...listDef.action, search_source: { ...listDef.action.search_source!, refresh: { on_events: ["notes.changed"] } } } },
      readDef,
    ],
    handlers: [
      {
        capability_id: "notes.search.entries",
        handle: async () => {
          lists += 1;
          return {
            collection_revision: "rev-1",
            next_cursor: null,
            entries: [
              { subject: { kind: "note", id: "ok" }, revision: "1", title: "Healthy Doc", summary: "ok summary", content: "context", updated_at: "2026-10-07T00:00:00.000Z" },
              { subject: { kind: "note", id: "flaky" }, revision: "1", title: "Flaky Doc", summary: "flaky summary", content: "context", updated_at: "2026-10-07T00:00:00.000Z" },
            ],
          };
        },
      },
      {
        capability_id: "notes.subject.read",
        handle: async (_caller, raw) => {
          const id = (raw as { subject_id: string }).subject_id;
          if (id === "flaky") {
            brokenReads += 1;
            if (!brokenReadable) throw new Error("temporarily locked");
            return { subject: { kind: "note", id }, revision: "1", title: "Flaky Doc", content: "recovered body keyword" };
          }
          return { subject: { kind: "note", id }, revision: "1", title: "Healthy Doc", content: "healthy body content" };
        },
      },
    ],
  });
  const search = new SearchService({ index, clock: () => now, budgetMs: 5_000, refreshDelayMs: 5, indexer: async () => ({ client: actions, caller: person }) });
  t.after(async () => { await search.close(); index.close(); await rm(home, { recursive: true, force: true }); });
  const caller = { client: actions, caller: person };

  const first = await search.query(caller, { query: "healthy body" });
  assert.equal(first.hits.length, 1);
  assert.equal(lists, 1);
  assert.equal(brokenReads, 1);

  // Healthy sibling stays visible in catalog() and source is not unsettled.
  const cat = await search.indexedCatalog(caller);
  assert.deepEqual(cat.unsettled(), []);
  assert.equal(cat.catalog(projectId).entries.find(e => e.object_id === "ok")?.has_content, true);

  // Querying again before RETRY_MS must not re-list or re-read the pending doc.
  now += 2_000;
  await search.query(caller, { query: "Flaky" });
  assert.equal(lists, 1, "must back off instead of re-listing on every keystroke");
  assert.equal(brokenReads, 1);

  // After RETRY_MS, once readable, the pending doc recovers its full context and stops retrying.
  brokenReadable = true;
  now += 10_000;
  const recovered = await search.query(caller, { query: "recovered body keyword" });
  assert.equal(recovered.hits.length, 1);
  assert.equal(recovered.hits[0]?.subject.id, "flaky");
  assert.equal(brokenReads, 2);

  now += 30_000;
  await search.query(caller, { query: "recovered body keyword" });
  assert.equal(brokenReads, 2, "once recovered, no more pending retries occur while collection_revision is unchanged");
});

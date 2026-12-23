// Batch 111-3b (publish-and-reference 第 5、6 步 item 4): a version the 成果库 keeps itself puts its body into the Home's asset store, owned by the
// 成果库 (`system.artifacts`), one asset per project and version; the row stays the fact, a reference to that body. These cases cover the helpers,
// the registration rule, that the kept-version rebuild leaves such rows alone while the replication journal carries them, and that each reader of
// a single version hands out the body. Every 成果 is such a reference (its owner's version, or a body the 成果库 keeps): the table and the
// registration refuse one with inline content. Each case has its own library and, where it reads bodies, its own Home.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionService, assertActionInput } from "@molis-ai/molis-work-kernel";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { artifactLinkKinds, openLibraryOriginal, versionBodyContent, versionBodyJson } from "@molis-ai/molis-work-app-local-host";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { artifactWorkbench } from "@molis-ai/molis-work-app-workbench";
import {
  artifactContentDigest, canonicalArtifactJson, normalizeArtifactPayload, ARTIFACT_ACTIONS, ARTIFACT_PRODUCER, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, ArtifactsModule, ProcessItemsModule, artifactReplicationJournalSql,
  artifactsActions, contentAssetOf, createArtifactActionHandlers, createArtifactsSchema, createPluginArtifactOperations, isOwnerKeptVersion, libraryBodyOf,
  libraryBodyUuid, libraryOriginalAsset, ownerLineId, withLibraryLine, type ArtifactBrowserView, type ArtifactsSqliteDatabase,
} from "@molis-ai/molis-work-module-artifacts";
import { createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES, IMPORTED_DOCUMENT_TYPE, importedDocumentFile, type ArtifactVersionRecord, type RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { ActionCallContext, ActionSubjectContext, FileContent, SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";

const PROJECT = "project-library-body", OTHER_PROJECT = "project-elsewhere";
const OWNER = "4f8f3e0e-1f7a-4c8e-9a43-0c6b9b1b2a10", CONSUMER = "83d13fd7-8764-4c78-8bb1-802aa4a69ef4";
const TYPE = "a9c2b4f1-7d3e-4d0a-8b1c-2e5f6a7b8c9d";
const TEXT = "# 季度纪要\n\n本季度完成迁移。";
const DOCUMENT = { title: "季度纪要", content: TEXT, format: "markdown", source: "file", source_id: "notes-1", warnings: [] };
const UNAVAILABLE = { code: "actions.subject_unavailable", text_key: "workbench.artifacts.error.version-unavailable" };
const REFUSED = { code: "artifacts.artifact.content_invalid", text_key: "common.error.invalid" };
const person: ActionCallContext = { actor_id: "person", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifacts:read"] };

/** One project's 成果库 and process items on an in-memory library, with the replication journal's marks recorded in `marks`. */
function library(projectIds: readonly string[] = [PROJECT]) {
  const db = openTestSqlite(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE project_root (project_id TEXT PRIMARY KEY); CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL);
    CREATE TABLE marks (key TEXT NOT NULL);`);
  for (const id of projectIds) db.prepare("INSERT INTO project_root VALUES (?)").run(id);
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  createContextLedgerSchema(db);
  db.exec(artifactReplicationJournalSql(key => `INSERT INTO marks (key) VALUES (${key});`));
  const ports = { db: db as unknown as ArtifactsSqliteDatabase, now: () => "2026-12-17T00:00:00.000Z",
    appendEvent: (event: { projectId: string }) => Number(db.prepare("INSERT INTO events (project_id) VALUES (?)").run(event.projectId).lastInsertRowid),
    eventCursor: (id: string) => Number((db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM events WHERE project_id = ?").get(id) as { n: number }).n) };
  const artifacts = new ArtifactsModule(ports), process = new ProcessItemsModule(ports);
  const marked = () => (db.prepare("SELECT DISTINCT key FROM marks").all() as Array<{ key: string }>).map(row => JSON.parse(row.key) as [string, string, string]);
  return { db, artifacts, process, marked, close: () => db.close() };
}

/** A registration of the imported-file type, as the 成果库 writes one; the content and UUID are the case's. */
function documentRegistration(content: RegisterArtifactVersionInput["content"], more: Partial<RegisterArtifactVersionInput> = {}): RegisterArtifactVersionInput {
  return { project_id: PROJECT, actor_id: "person", artifact_id: "document-1", version: 1, artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version: 1,
    producer: ARTIFACT_PRODUCER, content, origin: { kind: "imported", file_name: "季度纪要.md" }, title: "季度纪要", media_type: "text/markdown", ...more };
}

/** A Home with its asset store and one permission service, and a 成果库 whose readers read bodies through the Host's reader. */
async function rig(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "molis-library-body-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { database, close } = memoryPermissionDatabase();
  t.after(close);
  const permissions = createPermissionService({ database, invalidations: () => () => {}, callEnded: () => () => {},
    host: { enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false } });
  const reader = { homeDirectory: home, permissions: () => permissions };
  const lib = library();
  t.after(lib.close);
  const ledger = createContextLedger(lib.db, { authorize: () => true });
  const actions = new ActionService();
  actions.registerProvider({
    provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: ARTIFACTS_PROVIDER_TITLE, kind: "plugin", project_id: PROJECT },
    definitions: ARTIFACT_ACTIONS,
    handlers: createArtifactActionHandlers({ projectId: PROJECT, artifacts: lib.artifacts, ledger: ledger.query, importSources: () => ({}),
      keptContent: (artifact, caller, read) => versionBodyContent(reader, caller, artifact, read),
      keptOriginal: async (artifact, original, caller) => openLibraryOriginal(reader, caller, artifact, original).bytes(),
      importDocument: async () => { throw new Error("read-only fixture"); }, openProjectReference: async () => { throw new Error("must not fetch a file"); } }),
  });
  const store = openAssetBlobStore(home);
  /** Puts the body first, then registers the reference to it, as a writer of library-kept versions does. */
  const keep = async (payload: unknown = DOCUMENT, more: Partial<RegisterArtifactVersionInput> = {}) => {
    const version_uuid = randomUUID(), artifact_id = more.artifact_id ?? "document-1";
    const body = libraryBodyOf({ project_id: PROJECT, version_uuid, artifact_id }, payload);
    await store.put(body.asset);
    return lib.artifacts.commands.registerVersion(documentRegistration(body.content, { version_uuid, ...more })).artifact;
  };
  const invoke = <O>(capability_id: string, input: unknown, caller: ActionCallContext = person) =>
    actions.invoke(caller, { capability_id, provider_id: ARTIFACTS_PROVIDER_ID }, input) as Promise<O>;
  return { home, reader, store, lib, keep, invoke };
}

test("a library-kept body is one asset per project and version, named apart from the version and from every other project", () => {
  const version = randomUUID();
  const here = libraryBodyUuid(PROJECT, version);
  assert.ok(isAssetUuid(here));
  assert.equal(libraryBodyUuid(PROJECT, version), here, "the same project and version name the same body on every device");
  assert.notEqual(libraryBodyUuid(OTHER_PROJECT, version), here, "the same version in another project has a body of its own");
  assert.notEqual(libraryBodyUuid(PROJECT, randomUUID()), here);
  assert.notEqual(here, version);
  const body = libraryBodyOf({ project_id: PROJECT, version_uuid: version, artifact_id: "document-1" }, DOCUMENT);
  assert.deepEqual({ ...body.asset, content: undefined }, { asset_uuid: here, owner: "system.artifacts", partition_id: PROJECT, object_id: "document-1",
    media_type: "application/json", content: undefined });
  assert.equal(body.content.content_ref, here);
  // The body is the canonical JSON of the payload, and the digest and size are that JSON's.
  const serialized = canonicalArtifactJson(normalizeArtifactPayload(DOCUMENT));
  assert.equal(new TextDecoder().decode(body.asset.content), serialized);
  assert.equal(body.content.digest, artifactContentDigest(serialized));
  assert.equal(body.content.size_bytes, Buffer.byteLength(serialized));
});

test("a 成果库 version with inline content is refused by the registration and by the table; a process item keeps its content in its row", () => {
  const lib = library();
  try {
    const inline = { kind: "inline", payload: DOCUMENT } as unknown as RegisterArtifactVersionInput["content"];
    assert.throws(() => lib.artifacts.commands.registerVersion(documentRegistration(inline, { artifact_id: "inline-copy" })), REFUSED);
    assert.deepEqual(lib.artifacts.query.listArtifacts(PROJECT), [], "nothing refused was written");
    // A row written past the registration (the store's own SQL) is refused by the table itself.
    const now = "2026-12-17T00:00:00.000Z";
    lib.db.prepare(`INSERT INTO artifacts (artifact_id, visibility, project_id, owner_actor_id, producer_plugin_id, producer_binding_signature, created_at)
      VALUES ('raw-inline', 'library', ?, 'person', ?, ?, ?)`).run(PROJECT, ARTIFACT_PRODUCER.plugin_id, ARTIFACT_PRODUCER.binding_signature, now);
    const insert = (visibility: "library" | "internal", artifact_id: string, title: string | null) => lib.db.prepare(`INSERT INTO artifact_versions (version_uuid, artifact_id,
      visibility, version, artifact_type_id, schema_version, content_kind, payload_json, content_ref, content_digest, size_bytes, scope, availability, lifecycle_state,
      created_by, created_at, origin_json, title, media_type) VALUES (?, ?, ?, 1, ?, 1, 'inline', '{}', NULL, ?, 2, 'personal', 'available', 'active', 'person', ?, ?, ?, ?)`)
      .run(randomUUID(), artifact_id, visibility, IMPORTED_DOCUMENT_TYPE, `sha256:${"d".repeat(64)}`, now,
        title === null ? null : JSON.stringify({ kind: "imported", file_name: "raw.md" }), title, title === null ? null : "text/markdown");
    assert.throws(() => insert("library", "raw-inline", "Raw"), /CHECK constraint failed/u);
    assert.equal((lib.db.prepare("SELECT COUNT(*) AS n FROM artifact_versions WHERE visibility = 'library'").get() as { n: number } | undefined)?.n, 0);
    // The same row as a process item is what process items are: inline content, written as it is.
    lib.db.prepare(`INSERT INTO artifacts (artifact_id, visibility, project_id, owner_actor_id, producer_plugin_id, producer_binding_signature, created_at)
      VALUES ('raw-inline', 'internal', ?, 'person', ?, ?, ?)`).run(PROJECT, OWNER, OWNER, now);
    insert("internal", "raw-inline", null);
    const item = lib.process.commands.registerVersion({ project_id: PROJECT, actor_id: "person", artifact_id: "process-inline", version: 1, artifact_type_id: TYPE,
      schema_version: 1, producer: { plugin_id: OWNER, binding_signature: OWNER }, content: { kind: "inline", payload: DOCUMENT } }).artifact;
    assert.deepEqual([item.content_kind, item.payload], ["inline", DOCUMENT]);
  } finally { lib.close(); }
});

test("a library reference names the version's own UUID, its body in this project, or the unavailable placeholder; anything else is refused", () => {
  const lib = library();
  try {
    const digest = `sha256:${"a".repeat(64)}`;
    const reference = (content_ref: string, extra: { available?: boolean } = {}) => ({ kind: "reference" as const, content_ref, digest, size_bytes: 5, ...extra });
    const register = (artifact_id: string, content: RegisterArtifactVersionInput["content"], version_uuid?: string) =>
      lib.artifacts.commands.registerVersion(documentRegistration(content, { artifact_id, ...(version_uuid ? { version_uuid } : {}) })).artifact;
    const kept = randomUUID(), owned = randomUUID();
    const library_kept = register("kept", reference(libraryBodyUuid(PROJECT, kept)), kept);
    assert.equal(contentAssetOf(library_kept), libraryBodyUuid(PROJECT, kept));
    assert.equal(isOwnerKeptVersion(library_kept), false, "the 成果库's own body is not an owner's version");
    assert.equal(contentAssetOf(register("owned", reference(owned), owned)), owned);
    const placeholder = register("placeholder", reference("unavailable://restored", { available: false }));
    assert.equal(placeholder.availability, "unavailable");
    assert.equal(contentAssetOf(placeholder), null);
    const before = lib.artifacts.query.listArtifacts(PROJECT).length;
    const refusals: Array<[string, RegisterArtifactVersionInput["content"], string | undefined]> = [
      ["another version's asset (a plugin's)", reference(randomUUID()), randomUUID()],
      ["the body of the same version in another project", reference(libraryBodyUuid(OTHER_PROJECT, kept)), kept],
      ["the body of another version", reference(libraryBodyUuid(PROJECT, randomUUID())), randomUUID()],
      ["a file locator", reference("https://example.invalid/private"), undefined],
      ["a body named without its version", reference(libraryBodyUuid(PROJECT, kept)), undefined],
      ["the placeholder said to be available", reference("unavailable://restored"), undefined],
      ["a body said to be unavailable", reference(libraryBodyUuid(PROJECT, kept), { available: false }), kept],
    ];
    for (const [what, content, version_uuid] of refusals) assert.throws(() => register(`refused-${what}`, content, version_uuid), REFUSED, what);
    assert.equal(lib.artifacts.query.listArtifacts(PROJECT).length, before, "nothing refused was written");
    // Process items keep their own rule: a reference that names no version is theirs to record.
    const item = lib.process.commands.registerVersion({ project_id: PROJECT, actor_id: "person", artifact_id: "process-item", version: 1, artifact_type_id: TYPE,
      schema_version: 1, producer: { plugin_id: OWNER, binding_signature: OWNER }, content: reference("https://example.invalid/private") }).artifact;
    assert.equal(item.content_ref, "https://example.invalid/private");
  } finally { lib.close(); }
});

test("the kept-version rebuild leaves library-kept rows alone, whatever the owner answers, and the replication journal carries them", () => {
  const lib = library();
  try {
    const digest = `sha256:${"b".repeat(64)}`;
    const keptRow = (artifact_id: string, producer: RegisterArtifactVersionInput["producer"]) => {
      const version_uuid = randomUUID();
      return lib.artifacts.commands.registerVersion(documentRegistration({ kind: "reference", content_ref: libraryBodyUuid(PROJECT, version_uuid), digest, size_bytes: 5 },
        { artifact_id, version_uuid, producer, artifact_type_id: TYPE })).artifact;
    };
    // One the 成果库 imported, and one a restored bundle brought onto the line of an owner that keeps its own versions.
    const line = ownerLineId(OWNER, "doc", "doc-1");
    const rows = [keptRow("document-1", ARTIFACT_PRODUCER), keptRow(line, { plugin_id: OWNER, binding_signature: OWNER })];
    const read = () => rows.map(row => lib.artifacts.query.getArtifactVersion(PROJECT, row));
    const before = read();
    const fixed: PluginFixedVersion = { version_uuid: randomUUID(), object_kind: "doc", object_id: "doc-1", ordinal: 1, source_revision: "1", artifact_type_id: TYPE,
      schema_version: 1, title: "Doc", media_type: "application/json", sha256: "c".repeat(64), size: 10, fixed_at: "2026-12-17T01:00:00.000Z", fixed_by: "person",
      withdrawn_at: null, local_refs_json: null };
    const owner = { plugin_id: OWNER, binding_signature: OWNER };
    assert.deepEqual(lib.artifacts.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [fixed] }), { added: 1, removed: 0, skipped: 0 });
    assert.equal(lib.artifacts.query.getArtifactVersion(PROJECT, fixed)?.version, 2, "the owner's version takes the number the library-kept one leaves");
    assert.deepEqual(read(), before);
    lib.artifacts.commands.reconcileOwnerVersions(PROJECT, owner, { unavailable: true, reason: "owner_unavailable" });
    assert.equal(lib.artifacts.query.getArtifactVersion(PROJECT, fixed)?.availability, "unavailable");
    assert.deepEqual(read(), before, "an owner that cannot answer marks only its own versions");
    lib.artifacts.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [] });
    assert.equal(lib.artifacts.query.getArtifactVersion(PROJECT, fixed), null);
    assert.deepEqual(read(), before, "an owner that no longer has a version drops only its own");
    assert.deepEqual(lib.artifacts.commands.keptVersionOwners(PROJECT), [], "no library-kept line is counted as an owner's");
    // The journal marks library-kept lines as facts to replicate, and never a line that only indexes an owner's versions.
    lib.artifacts.commands.reconcileOwnerVersions(PROJECT, owner, { versions: [{ ...fixed, object_id: "doc-2", version_uuid: randomUUID() }] });
    const marked = lib.marked();
    assert.ok(marked.some(([project, kind, id]) => project === PROJECT && kind === "artifact" && id === "document-1"));
    assert.ok(marked.some(([, , id]) => id === line));
    assert.equal(marked.some(([, , id]) => id === ownerLineId(OWNER, "doc", "doc-2")), false);
  } finally { lib.close(); }
});

test("each reader of one library-kept version hands out its body; lists carry no body", async t => {
  const { keep, invoke, lib, reader } = await rig(t);
  const kept = await keep();
  const stored = lib.artifacts.query.getArtifactVersion(PROJECT, kept)!;
  assert.equal(stored.payload, null, "the repository keeps no body for it");
  assert.equal(importedDocumentFile(stored), null, "a version whose body was not read has no file");
  const reference = { version_uuid: kept.version_uuid };
  const read = await invoke<{ selected: ArtifactVersionRecord }>(artifactsActions.read.capability_id, { reference });
  assert.deepEqual(read.selected.payload, DOCUMENT);
  assert.equal(importedDocumentFile(read.selected)?.text, TEXT);
  const browsed = await invoke<ArtifactBrowserView>(artifactsActions.browser.capability_id, { reference });
  assert.deepEqual(browsed.selected?.payload, DOCUMENT);
  assert.deepEqual(browsed.versions.map(version => version.payload), [null], "the list reads no body");
  const exported = await invoke<{ content: string }>(artifactsActions.export.capability_id, { reference });
  assert.deepEqual((JSON.parse(exported.content) as ArtifactVersionRecord).payload, DOCUMENT);
  const subject = await invoke<ActionSubjectContext>(artifactsActions.subject.capability_id, { subject_id: kept.version_uuid });
  assert.equal(subject.content, TEXT);
  const search = await invoke<{ entries: SearchEntry[] }>(artifactsActions.searchEntries.capability_id, { cursor: null, limit: 50 });
  assert.ok(search.entries.find(entry => entry.title === "季度纪要")?.summary.includes("本季度完成迁移"));
  const started = await invoke<{ body: string }>("artifacts.content.read", { item_id: kept.version_uuid });
  assert.equal(started.body, TEXT);
  const preview = await invoke<FileContent>(artifactsActions.preview.capability_id, { artifact: read.selected });
  assert.deepEqual([preview.media_type, preview.data], ["text/markdown", TEXT]);
  // A record handed over without its body (a plugin's, from `services.artifacts.read`) previews from this version's body, read for the caller.
  assert.deepEqual(await invoke<FileContent>(artifactsActions.preview.capability_id, { artifact: stored }), preview);
  await assert.rejects(invoke(artifactsActions.preview.capability_id, { artifact: { ...stored, version_uuid: randomUUID() } }), { code: "artifacts.unavailable" },
    "one that names no version here previews nothing");
  // The 成果库's page shows the body, and the asset UUID as nothing.
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const html = artifactWorkbench.fragments({ view: browsed, routePrefix: "/projects/current", primitives: { escape, text: escape, formatDate: value => value } });
  assert.ok(html.includes("本季度完成迁移"));
  assert.equal(html.includes(kept.content_ref!), false);
  // A plugin that consumes the type reads the body as itself (`services.artifacts.content`).
  const manifest = { plugin_uuid: CONSUMER, name: "Consumer", publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "artifact:read", reason: "Reads documents" }], capabilities: { provides: [] }, ui: { contributions: [] },
    artifacts: { produces: [], consumes: [{ artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version: 1 }] } } as unknown as PluginManifest;
  const pluginCaller: ActionCallContext = { actor_id: "person", project_id: PROJECT, audience: "plugin", principal: { kind: "plugin", plugin_uuid: CONSUMER }, permissions: [] };
  const operations = createPluginArtifactOperations({ api: lib.artifacts, process: lib.process, manifest, project_id: PROJECT, actor_id: "person", assertInput: assertActionInput,
    assertCallerCurrent: () => {}, authorize: () => {}, keptContent: version => versionBodyJson(reader, pluginCaller, version) });
  assert.deepEqual(await operations.client.content(reference), DOCUMENT);
  const unread = createPluginArtifactOperations({ api: lib.artifacts, process: lib.process, manifest, project_id: PROJECT, actor_id: "person", assertInput: assertActionInput,
    assertCallerCurrent: () => {}, authorize: () => {} });
  await assert.rejects(unread.client.content(reference), { code: "artifacts.plugin_incompatible", text_key: "workbench.artifacts.error.version-unavailable" }, "never handed over empty");
});

test("a read for a bundle (bytes_up_to) hands out a body that is not JSON and an imported file's original as base64, and holds back a version over its bytes without reading it", async t => {
  const { keep, invoke, lib, store } = await rig(t);
  // An owner's picture, kept by the owner and indexed in the 成果库.
  const picture = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 2]), sha256 = createHash("sha256").update(picture).digest("hex");
  const fixed: PluginFixedVersion = { version_uuid: randomUUID(), object_kind: "picture", object_id: "picture-1", ordinal: 1, source_revision: "1", artifact_type_id: TYPE,
    schema_version: 1, title: "封面", media_type: "image/png", sha256, size: picture.byteLength, fixed_at: "2026-12-17T01:00:00.000Z", fixed_by: "person",
    withdrawn_at: null, local_refs_json: null };
  await store.put({ asset_uuid: fixed.version_uuid, owner: OWNER, partition_id: PROJECT, object_id: "picture-1", media_type: "image/png", content: picture });
  lib.artifacts.commands.reconcileOwnerVersions(PROJECT, { plugin_id: OWNER, binding_signature: OWNER }, { versions: [fixed] });
  type Read = ArtifactBrowserView & { content_base64?: string; original_base64?: string; withheld_bytes?: number };
  const read = (version_uuid: string, more: Record<string, unknown>) => invoke<Read>(artifactsActions.read.capability_id, { reference: { version_uuid }, ...more });
  const bundled = await read(fixed.version_uuid, { with_content: true, bytes_up_to: 1024 });
  // An Agent or a workflow reads content as content: never a bundle's base64.
  for (const audience of ["agent", "workflow"] as const) {
    await assert.rejects(invoke(artifactsActions.read.capability_id, { reference: { version_uuid: fixed.version_uuid }, with_content: true, bytes_up_to: 1024 },
      { ...person, audience }), { code: "actions.forbidden" });
  }
  assert.deepEqual([bundled.selected?.payload, bundled.content_base64, bundled.withheld_bytes], [null, Buffer.from(picture).toString("base64"), undefined]);
  const held = await read(fixed.version_uuid, { with_content: true, bytes_up_to: picture.byteLength - 1 });
  assert.deepEqual([held.selected?.version_uuid, held.content_base64, held.withheld_bytes], [fixed.version_uuid, undefined, picture.byteLength]);
  const plain = await read(fixed.version_uuid, { with_content: true });
  assert.deepEqual([plain.selected?.payload, plain.content_base64], [null, undefined], "a read that does not ask for bytes is answered as before");
  // An imported file whose original is over the inline size: the original is kept beside its body and travels with it.
  const original = new Uint8Array(ARTIFACT_ORIGINAL_INLINE_MAX_BYTES + 1).fill(7), originalSha = createHash("sha256").update(original).digest("hex");
  const document = { ...DOCUMENT, format: "file", original_file: { filename: "大文件.pdf", mime: "application/pdf", sha256: originalSha, size_bytes: original.byteLength } };
  const kept = await keep(document, { artifact_id: "big-file", media_type: "application/pdf" });
  await store.put({ ...libraryOriginalAsset(kept, "application/pdf"), content: original });
  const whole = await read(kept.version_uuid, { with_content: true, bytes_up_to: kept.size_bytes + original.byteLength });
  assert.deepEqual(whole.selected?.payload, document);
  assert.equal(whole.original_base64, Buffer.from(original).toString("base64"));
  const over = await read(kept.version_uuid, { with_content: true, bytes_up_to: kept.size_bytes + original.byteLength - 1 });
  assert.deepEqual([over.selected?.payload, over.original_base64, over.withheld_bytes], [null, undefined, kept.size_bytes + original.byteLength],
    "the body and the original together are over: neither comes back");
});

test("an imported document a Goal delivered is embedded with its body, one whose body is missing says it is unavailable, and an input reads none", async t => {
  const { keep, lib, reader } = await rig(t);
  const ledger = createContextLedger(lib.db, { authorize: () => true });
  const actions = new ActionService();
  actions.registerProvider({
    provider: { provider_id: ARTIFACTS_PROVIDER_ID, plugin_id: ARTIFACTS_PROVIDER_ID, title: ARTIFACTS_PROVIDER_TITLE, kind: "plugin", project_id: PROJECT },
    definitions: ARTIFACT_ACTIONS,
    handlers: createArtifactActionHandlers({ projectId: PROJECT, artifacts: lib.artifacts, ledger: ledger.query, linkKinds: artifactLinkKinds(), importSources: () => ({}),
      keptContent: (artifact, caller, read) => versionBodyContent(reader, caller, artifact, read),
      importDocument: async () => { throw new Error("read-only fixture"); }, openProjectReference: async () => { throw new Error("must not fetch a file"); } }),
  });
  const delivered = await keep(DOCUMENT, { artifact_id: "delivered" }), input = await keep(DOCUMENT, { artifact_id: "input" });
  const version_uuid = randomUUID(), body = libraryBodyOf({ project_id: PROJECT, version_uuid, artifact_id: "missing" }, DOCUMENT);
  const missing = lib.artifacts.commands.registerVersion(documentRegistration(body.content, { artifact_id: "missing", version_uuid })).artifact;
  const at = { actor_id: "person", scope: { kind: "personal" as const, id: PROJECT } };
  for (const [type, version] of [["goal.output", delivered], ["goal.output", missing], ["goal.input", input]] as const) {
    ledger.commands.put(at, { key: `${type}:G1:${version.version_uuid}`, type, cause: "reason",
      source: { module: "plugins", plugin_id: goalsManifest.plugin_uuid, object_type: "goal", id: "G1", version: null, scope: at.scope },
      target: { module: "artifacts", id: version.version_uuid, version: null, scope: at.scope } });
  }
  const { embeds } = await actions.invoke(person, { capability_id: artifactsActions.subjectEmbeds.capability_id, provider_id: ARTIFACTS_PROVIDER_ID }, { subject_id: "G1" }) as
    { embeds: Array<{ relationship: string; view: ArtifactBrowserView }> };
  const shown = (version: ArtifactVersionRecord) => embeds.find(embed => embed.view.requested?.version_uuid === version.version_uuid)!;
  assert.deepEqual(shown(delivered).view.selected?.payload, DOCUMENT, "the Goal page shows what it delivered");
  assert.deepEqual([shown(missing).view.selected?.payload, shown(missing).view.compatibility?.reason], [null, "artifact_unavailable"],
    "a body that cannot be read is said to be unavailable, never shown as an empty document, and the others still show");
  assert.equal(shown(input).view.selected?.payload, null, "an input shows its title and state, so its body is not read");
});

test("a library-kept body that is missing is the version being unavailable, never empty content, and search still finds it by title", async t => {
  const { store, invoke, lib } = await rig(t);
  const version_uuid = randomUUID();
  const body = libraryBodyOf({ project_id: PROJECT, version_uuid, artifact_id: "document-1" }, DOCUMENT);
  const kept = lib.artifacts.commands.registerVersion(documentRegistration(body.content, { version_uuid })).artifact;
  const reference = { version_uuid: kept.version_uuid };
  for (const capability of [artifactsActions.read.capability_id, artifactsActions.browser.capability_id, artifactsActions.export.capability_id]) {
    await assert.rejects(invoke(capability, { reference }), UNAVAILABLE, capability);
  }
  await assert.rejects(invoke(artifactsActions.subject.capability_id, { subject_id: kept.version_uuid }), UNAVAILABLE);
  await assert.rejects(invoke("artifacts.content.read", { item_id: kept.version_uuid }), UNAVAILABLE);
  const search = await invoke<{ entries: SearchEntry[] }>(artifactsActions.searchEntries.capability_id, { cursor: null, limit: 50 });
  assert.deepEqual(search.entries.map(entry => [entry.title, entry.summary]), [["季度纪要", ""]]);
  // Once the body is kept, the same version reads.
  await store.put(body.asset);
  assert.deepEqual((await invoke<{ selected: ArtifactVersionRecord }>(artifactsActions.read.capability_id, { reference })).selected.payload, DOCUMENT);
});

test("the Host's 成果库 page, file route and side panel read a library-kept imported file through the person's call", { timeout: 60_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const project = await home.project("资料正文");
  const version_uuid = randomUUID();
  const body = libraryBodyOf({ project_id: project.project_id, version_uuid, artifact_id: "document-1" }, DOCUMENT);
  await openAssetBlobStore(home.home).put(body.asset);
  await home.host.withProject(project.reference, ({ artifacts }) => artifacts.commands.registerVersion(documentRegistration(body.content, { project_id: project.project_id, version_uuid })));
  const at = (path: string, headers: Record<string, string> = {}) => home.request(`/projects/${project.project_id}${path}`, { headers: { "accept-language": "zh", ...headers } });
  const file = await at(`/api/artifacts/versions/${version_uuid}/file`);
  assert.equal(file.status, 200);
  assert.equal(await file.text(), TEXT);
  const detail = await (await at(`/artifacts/versions/${version_uuid}`, { "x-molis-work-fragment": "artifact-workbench" })).text();
  assert.ok(detail.includes("本季度完成迁移"));
  assert.equal(detail.includes(body.content.content_ref), false);
  const sources = (await (await at("/api/side/files/sources")).json() as { sources: Array<{ id: string; kinds: Array<{ kind: string }> }> }).sources;
  const source = sources.find(item => item.kinds.some(kind => kind.kind === "artifact"));
  assert.ok(source, JSON.stringify(sources));
  const side = await (await at(`/api/side/files/content?source=${encodeURIComponent(source.id)}&kind=artifact&id=${version_uuid}`)).json() as { via: string; content: FileContent };
  assert.deepEqual([side.via, side.content.data], ["owner", TEXT]);
});

// An import puts a version's assets and then registers it, and lets go of them if it fails; assets are named by version, so two writes of the
// same file into one line put the same ones. The second write of a line starts only once the first has finished; another line does not wait.
test("writes of one 成果库 line take turns in this Host, so one that fails cannot let go of assets another has put and not yet registered; other lines do not wait", async () => {
  const order: string[] = [], first = Promise.withResolvers<void>();
  const one = withLibraryLine("project-a", "line-1", async () => { order.push("first starts"); await first.promise; order.push("first ends"); throw new Error("first failed"); });
  const two = withLibraryLine("project-a", "line-1", async () => { order.push("second starts"); return "second"; });
  const other = withLibraryLine("project-a", "line-2", async () => { order.push("other line"); return "other"; });
  const elsewhere = withLibraryLine("project-b", "line-1", async () => { order.push("other project"); return "elsewhere"; });
  assert.deepEqual([await other, await elsewhere], ["other", "elsewhere"]);
  assert.deepEqual(order, ["first starts", "other line", "other project"], "the second write of line-1 has not started while the first is under way");
  first.resolve();
  await assert.rejects(one, /first failed/);
  assert.equal(await two, "second");
  assert.deepEqual(order, ["first starts", "other line", "other project", "first ends", "second starts"]);
  // A turn that failed leaves the line free: the next write runs.
  assert.equal(await withLibraryLine("project-a", "line-1", async () => "after"), "after");
});

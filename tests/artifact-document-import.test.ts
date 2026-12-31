import "./fixtures/own-home.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { serviceInstance, startService } from "./fixtures/integration-plugins.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, homeIntegrationRegistry, LocalProjectDatabase, molisWorkHostProjectReference, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { ARTIFACT_PRODUCER, ArtifactsModule, artifactsActions, artifactAnalysisContext, artifactVersionPath, DOCUMENT_ARTIFACT_TYPE, importArtifactDocument, isLibraryKeptVersion, libraryBodyUuid, libraryOriginalUuid, type ArtifactDocumentImportPorts, type ArtifactImportResult, type ImportedArtifactDocument, type LibraryAssetWriter } from "@molis-ai/molis-work-module-artifacts";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { documentImportConnections, documentImportOffers, importLocalArtifactDocument } from "../apps/local-host/dist/artifact-document-import.js";
import { pageText } from "./fixtures/page-text.js";
import { compoundFile, office97 } from "./fixtures/office-97.js";
import { blankPng, epub, odt, pptx, rtf, wordDocument, xlsx } from "./fixtures/office-files.js";
import { GoalProjectApplication, boardSnapshot, seedBoard } from "./fixtures/goal-application.js";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { openAssetBlobStore, openSqliteConnection, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { libraryAssets, withBody } from "./fixtures/artifacts.js";
import { keepLibraryVersion, type LibraryVersionInput } from "./fixtures/library-versions.js";
import { writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { typedActionClient } from "./fixtures/typed-actions.js";

const controlToken = "artifact-import-test-control-token-0123456789";
/** What the same import answers again: it made no version, so there is none to take back. */
const reusing = <T extends { reused: boolean; made_version_uuid?: string }>({ made_version_uuid: _made, ...result }: T) => ({ ...result, reused: true });
const markdown = "# 导入验收\n\n保留中文正文和 **Markdown**。\n\n<script>importAttack()</script>\n";

/** `pages`: the project is a catalog project that enables Pages (batch 107: a database with no project list runs no per-partition plugin). */
async function fixture(t: test.TestContext, { pages = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-artifact-import-"));
  await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
  let databasePath = join(directory, "fixture.db"), projectId = DEMO_PROJECT_ID;
  if (pages) {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
    try {
      const created = await catalog.createProject({ display_name: "Import project", actor_id: "fixture-user" });
      catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "fixture-user" });
      ({ database_path: databasePath, project_id: projectId } = created);
    } finally { catalog.close(); }
  }
  seedBoard(databasePath, projectId);
  const store = new LocalProjectDatabase(databasePath);
  const coordinator = new GoalProjectApplication(store), library = openProjectVersionStores(store);
  let server: ReturnType<typeof createMolisWorkWebServer>;
  let origin = "";
  const stop = async () => {
    if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
  const start = async () => {
    server = createMolisWorkWebServer({ databasePath, projectId, homeDirectory: directory, controlToken });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    origin = `http://127.0.0.1:${address.port}`;
    // Match the existing Artifact browser fixture: finish host initialization before snapshots.
    await (await fetch(origin + "/health")).text();
  };
  t.after(async () => { await stop(); store.close(); await rm(directory, { recursive: true, force: true }); });
  await start();
  const headers = (key: string = randomUUID()) => ({
    "content-type": "application/json", origin, "accept-language": "zh",
    "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": key,
  });
  const post = (body: unknown, key?: string) => fetch(origin + "/api/artifacts/import", {
    method: "POST", headers: headers(key), body: JSON.stringify(body),
  });
  const rawPost = (body: string | Buffer, requestHeaders: Record<string, string>) => fetch(origin + "/api/artifacts/import", {
    method: "POST", headers: requestHeaders, body: body as BodyInit,
  });
  // The 成果 surface as the workbench reads it; a person's direct visit is redirected into the workbench (checked below).
  const get = (path: string, extraHeaders: Record<string, string> = {}) => fetch(origin + path, { headers: { "accept-language": "zh", "x-molis-work-fragment": "artifact-workbench", ...extraHeaders } });
  // A version as the one reader of it gets it: a body the 成果库 keeps itself (batch 111-3b) comes with the record.
  const body = (reference: { version_uuid: string }) => withBody(directory, library.artifacts.query.getArtifactVersion(projectId, reference));
  return { store, coordinator, library, body, post, rawPost, get, headers, origin, directory, projectId, restart: async () => { await stop(); await start(); } };
}

test("document file HTTP import registers, previews, exports, reuses and survives restart", async t => {
  const { store, library, body, post, get, origin, restart } = await fixture(t);
  const before = boardSnapshot(store, DEMO_PROJECT_ID);
  // Importing is one entry for the whole project, the side panel's 资料 tab (specs/project-knowledge §8); the 成果库 points there.
  const directory = await (await get("/artifacts")).text();
  assert.doesNotMatch(directory, /data-artifact-import-open|data-artifact-import-dialog/);
  const oldPage = await get("/artifacts/import");
  assert.doesNotMatch(await oldPage.text(), /data-artifact-import-form/);
  const file = { source: "file", filename: "导入验收.md", content: markdown };
  const response = await post(file, "first-file-import");
  assert.equal(response.status, 201);
  const imported = await response.json() as ArtifactImportResult;
  assert.equal(imported.text_available, true); // QEA-28: the import result reports text, not just a saved version.
  assert.equal(imported.version, 1);
  assert.equal(imported.reused, false);
  assert.deepEqual(imported.warnings, []);
  const row = library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, imported);
  assert.ok(row);
  // The 成果库 keeps an imported file's body itself (batch 111-3b): the row is a reference to it, and the version reads as an inline one did.
  assert.ok(isLibraryKeptVersion(row));
  assert.equal(row.content_ref, libraryBodyUuid(DEMO_PROJECT_ID, row.version_uuid));
  assert.equal(row.payload, null);
  const artifact = body(imported);
  assert.ok(artifact);
  assert.equal(artifact.artifact_type_id, DOCUMENT_ARTIFACT_TYPE);
  assert.equal(artifact.scope, "personal");
  assert.equal((artifact.payload as Record<string, unknown>).content, markdown);
  assert.equal((artifact.metadata as Record<string, unknown>).source, "file");
  const direct = await fetch(origin + imported.url, { redirect: "manual" });
  assert.equal(direct.status, 302, "a direct visit opens the workbench");
  assert.equal(new URL(direct.headers.get("location")!, origin).searchParams.get("openItem"), imported.url);
  await direct.text();
  const detail = await get(imported.url);
  assert.equal(detail.status, 200);
  const html = await detail.text();
  assert.match(html, /<h1>导入验收<\/h1>/);
  // The imported file's owner previews it (artifact-positioning A4): Markdown rendered read-only.
  assert.match(html, /data-artifact-business-preview/);
  assert.match(html, /保留中文正文和 <strong>Markdown<\/strong>/);
  assert.match(html, /&lt;script&gt;importAttack\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>importAttack\(\)<\/script>/);
  assert.match(html, /原文后续修改不会自动同步/);
  assert.doesNotMatch(html, /没有兼容插件/);
  const exported = await get(`/api${imported.url}/export`);
  assert.equal(exported.status, 200);
  assert.equal(exported.headers.get("content-disposition"), 'attachment; filename="artifact-v1.json"');
  assert.deepEqual(await exported.json(), artifact);

  const replay = await post(file, "first-file-import");
  assert.equal(replay.status, 409, "a repeated mutation key must not execute twice");
  await replay.text();
  const duplicate = await post(file);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), reusing(imported));
  assert.equal(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID).length, 1);

  await restart();
  const restored = await get(`/api${imported.url}/export`);
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), artifact);
  assert.match(await (await get(imported.url)).text(), /保留中文正文和 \*\*Markdown\*\*/);
  const importedAgain = await post(file);
  assert.equal(importedAgain.status, 200);
  assert.deepEqual(await importedAgain.json(), reusing(imported));
  const after = boardSnapshot(store, DEMO_PROJECT_ID);
  for (const field of ["goals", "evidence", "runs", "reviews"] as const) assert.deepEqual((after as unknown as Record<string, unknown>)[field], (before as unknown as Record<string, unknown>)[field]);
});

test("SLIM-20 file imports keep the full title on text and original-file versions", async t => {
  const { library, body, post, projectId } = await fixture(t);
  const files = [
    { title: "文".repeat(501), filename: "notes.md", content: markdown },
    { title: "📚".repeat(251), filename: "sample.bin",
      original_file: { filename: "sample.bin", mime: "application/octet-stream", data_base64: "AQI=" } },
  ];
  for (const { title, ...file } of files) {
    const response = await post({ source: "file", ...file, title: `  ${title}\t` });
    assert.equal(response.status, 201, await response.clone().text());
    const imported = await response.json() as ArtifactImportResult;
    assert.equal(imported.title, title);
    const version = library.artifacts.query.getArtifactVersion(projectId, imported);
    assert.ok(version);
    assert.equal(version.title, title);
    assert.equal((body(version)!.payload as Record<string, unknown>).title, title);
  }
  for (const [index, blank] of ["", " \t "].entries()) {
    const response = await post({ source: "file", filename: `blank-title-${index}.md`, content: `${markdown}\n${index}`, title: blank });
    assert.equal(response.status, 201, "a blank title is named after the file, not refused");
    assert.equal((await response.json() as ArtifactImportResult).title, `blank-title-${index}`);
  }
});

test("QEA-79: HTML import extracts readable content, preserves its source and never executes its markup", async t => {
  const { body, post, get } = await fixture(t);
  const original = '<!doctype html><html><head><title>导出的文档</title></head><body><h1>导出的文档</h1><p>真实正文 <strong>保留文字</strong> &#x1f642; &#999999999999;</p><script>htmlAttack()</script><template>hiddenTemplate</template><script>unfinishedScript()';
  const response = await post({ source: "file", filename: "export.html", content: original });
  assert.equal(response.status, 201);
  const imported = await response.json() as ArtifactImportResult;
  assert.deepEqual(imported.warnings, [{ owner: "workbench", key: "workbench.import.warning-html-snapshot" }]);
  const artifact = body(imported)!;
  assert.equal(artifact.schema_version, 1);
  const payload = artifact.payload as Record<string, unknown>;
  assert.deepEqual(payload.warnings, [{ key: "workbench.import.warning-html-snapshot" }]);
  assert.equal(payload.original_html, original);
  assert.equal(payload.title, "导出的文档");
  assert.match(String(payload.content), /真实正文/);
  assert.match(String(payload.content), /🙂/);
  assert.doesNotMatch(String(payload.content), /htmlAttack|hiddenTemplate|unfinishedScript|<script>/);
  const html = await (await get(imported.url)).text();
  assert.match(html, /artifact-document-warnings/);
  assert.match(html, /真实正文/);
  assert.doesNotMatch(html, /<script>htmlAttack\(\)<\/script>/);
  const exported = await (await get(`/api${imported.url}/export`)).json() as { payload: Record<string, unknown> };
  assert.equal(exported.payload.original_html, original);
});

test("QEA-80: schema 1 imports stay exact through restart, download and continue, while unsupported schemas are refused", async t => {
  const { store, library, body, post, get, headers, origin, restart, projectId, directory } = await fixture(t, { pages: true });
  const artifacts = library.artifacts, project_id = projectId, filename = "snapshot.html", source_id = "fixed-html-source";
  const original = "<!doctype html><title>Fixed snapshot</title><p>Fixed body</p>";
  const sourceFile = { filename, mime: "text/html", data_base64: Buffer.from(original).toString("base64") };
  const importedId = (source: string) => `document-${createHash("sha256").update(JSON.stringify([project_id, "file", source])).digest("hex")}`;
  // A version the 成果库 keeps itself, its body in the Home's asset store (batch 111-3b).
  const snapshot = (source: string, schema_version: number): LibraryVersionInput => ({
    project_id, actor_id: LOCAL_PERSON_ACTOR_ID, artifact_id: importedId(source), version: 1,
    artifact_type_id: DOCUMENT_ARTIFACT_TYPE, schema_version, producer: ARTIFACT_PRODUCER,
    scope: "personal", title: "Fixed snapshot", media_type: "text/markdown", origin: { kind: "imported", file_name: filename },
    payload: { source: "file", source_id: source, source_url: null, title: "Fixed snapshot", content: "Fixed body",
      format: "markdown", warnings: [{ key: "workbench.import.warning-html-snapshot" }], original_html: original, original_file: sourceFile },
  });
  // Versions saved by an unsupported schema: the current Host owns schema 1 and refuses writes/reads of other schemas.
  const history = new ArtifactsModule({ db: store.db, homeOwner: LOCAL_PERSON_ACTOR_ID, appendEvent: store.appendEvent.bind(store), eventCursor: store.eventCursor.bind(store) });
  const unsupported = snapshot("future-fixed-source", 2);
  await assert.rejects(keepLibraryVersion(directory, artifacts, unsupported), { code: "artifacts.artifact.type_undeclared" });
  const future = (await keepLibraryVersion(directory, history, unsupported)).artifact;
  const futurePath = artifactVersionPath(future);

  const input = { source: "file", source_id, filename, content: original, original_file: sourceFile };
  const response = await post(input);
  assert.equal(response.status, 201, await response.clone().text());
  const current = await response.json() as ArtifactImportResult;
  assert.deepEqual([current.artifact_id, current.version, current.reused], [importedId(source_id), 1, false]);
  const saved = artifacts.query.getArtifactVersion(project_id, current)!;
  assert.equal(saved.schema_version, 1);
  const repeated = await post(input);
  assert.equal(repeated.status, 200);
  assert.deepEqual(await repeated.json(), reusing(current));

  const path = artifactVersionPath(saved);
  const page = await (await get(path)).text();
  assert.equal([...page.matchAll(/data-artifact-continue="94020ba8-1177-4976-a21a-f2ee58b702e2"/gu)].length, 1);
  assert.equal(await (await get(`/api${path}/file`)).text(), original);
  const continued = await fetch(origin + "/api/artifacts/continue", { method: "POST", headers: headers(),
    body: JSON.stringify({ reference: { version_uuid: saved.version_uuid }, plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" }) });
  assert.equal(continued.status, 201, await continued.clone().text());
  assert.equal((await continued.json()).open.surface, PAGES_PLUGIN_ID);

  for (const blocked of [futurePath, `/api${futurePath}/file`]) {
    const refused = await get(blocked);
    assert.equal(refused.status, 503);
    assert.match(await refused.text(), /artifacts\.document\.unsupported_version/u);
  }
  const unknown = await post({ ...input, source_id: "future-fixed-source" });
  assert.equal(unknown.status, 503);
  assert.match(await unknown.text(), /artifacts\.document\.unsupported_version/u);
  assert.deepEqual(artifacts.query.latestArtifactVersion(project_id, future.artifact_id), future);

  await restart();
  assert.deepEqual(await (await get(`/api${path}/export`)).json(), body(saved), "the original payload, digest, timestamp and reference survive restart");
  assert.match(await (await get(current.url)).text(), /已提取 HTML 文本/u);
});

for (const stop of ["cancel", "revoke"] as const) test(`HTML import ${stop} after real parsing leaves no Artifact and a fresh call recovers`, async t => {
  const { library, body, directory } = await fixture(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), controller = new AbortController();
  const input = { source: "file", filename: "page.html", content: "<head><title>Page</title></head><p>Original body</p>" };
  const ports = { projectId: DEMO_PROJECT_ID, actorId: "fixture-owner", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "/projects/current", artifacts: library.artifacts };
  const previous = library.artifacts.query.listArtifacts(DEMO_PROJECT_ID);
  const pending = runWithMolisWorkHome(directory, () => importLocalArtifactDocument(input, { ...ports, signal: controller.signal, beforeSave: async () => {
    entered.resolve(); await release.promise;
    if (stop === "revoke") throw new Error("revoked after parsing");
  } }));
  const rejected = assert.rejects(pending, stop === "cancel" ? { name: "AbortError" } : /revoked after parsing/);
  try {
    await entered.promise;
    if (stop === "cancel") controller.abort();
    release.resolve(); await rejected;
    assert.deepEqual(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID), previous);
    assert.deepEqual(openAssetBlobStore(directory).bytesByOwner(), [], "nor anything in the asset store");
    const saved = await runWithMolisWorkHome(directory, () => importLocalArtifactDocument(input, ports));
    const record = body(saved)!;
    assert.equal((record.payload as Record<string, unknown>).original_html, input.content);
    assert.equal((record.payload as Record<string, unknown>).content, "Original body");
  } finally { release.resolve(); }
});

test("invalid, empty, oversized and unauthorized imports leave Artifact records unchanged and can recover", async t => {
  const { library, post, rawPost, headers } = await fixture(t);
  const before = library.artifacts.query.listArtifacts(DEMO_PROJECT_ID);
  const cases: Array<{ body: unknown; status: number; code: string }> = [
    // R4B-01: production import refusals retain kind and reason under the Artifacts owner.
    { body: { source: "unsupported" }, status: 400, code: "artifacts.document.source_invalid" },
    { body: { source: "file", filename: "empty.md", content: " \n\t" }, status: 400, code: "artifacts.document.empty" },
    { body: { source: "file", filename: "binary.txt", content: "\u0000binary" }, status: 400, code: "artifacts.document.binary" },
    // Any file is accepted (artifact-positioning A3), but one that is not text must come with its original bytes.
    { body: { source: "file", filename: "report.pdf", content: "PDF" }, status: 400, code: "artifacts.document.original_invalid" },
    { body: { source: "file", filename: "report.pdf", original_file: { filename: "report.pdf", mime: "application/pdf", data_base64: "not base64!" } }, status: 400, code: "artifacts.document.original_invalid" },
    { body: { source: "file", filename: "../report.md", content: "body" }, status: 400, code: "artifacts.document.filename_invalid" },
    { body: { source: "file", filename: "body.md", content: 42 }, status: 400, code: "artifacts.document.content_invalid" },
  ];
  for (const example of cases) {
    const response = await post(example.body);
    assert.equal(response.status, example.status, example.code);
    assert.equal((await response.json() as { code: string }).code, example.code);
    assert.deepEqual(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID), before);
  }
  for (const body of ["{broken", "null", "[]", Buffer.from([0xff, 0xfe])]) {
    const response = await rawPost(body, headers());
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { code: string }).code, "artifacts.document.request_invalid");
  }
  const beyondBuffer = await post({ source: "file", filename: "large.md", content: "x".repeat(13 * 1024 * 1024) });
  assert.equal(beyondBuffer.status, 413);
  const refusal = await beyondBuffer.json() as { code: string; text_key: string; text_args: { limit: number }; details: { max_bytes: number } };
  assert.equal(refusal.code, "artifacts.document.too_large");
  assert.equal(refusal.text_key, "workbench.artifacts.error.import-limit");
  assert.equal(refusal.details.max_bytes, 12 * 1024 * 1024 + 16_384);
  assert.equal(refusal.text_args.limit, refusal.details.max_bytes);
  const file = { source: "file", filename: "valid.txt", content: "可以重试并导入" };
  const validBody = JSON.stringify(file);
  for (const missing of ["origin", "x-molis-work-control-token"] as const) {
    const requestHeaders: Record<string, string> = headers();
    delete requestHeaders[missing];
    const response = await rawPost(validBody, requestHeaders);
    assert.equal(response.status, 403, missing);
    await response.text();
  }
  for (const change of [{ origin: "https://malicious.example" }, { "x-molis-work-control-token": "incorrect-token" }]) {
    const response = await rawPost(validBody, { ...headers(), ...change });
    assert.equal(response.status, 403);
    await response.text();
  }
  const noKey: Record<string, string> = headers();
  delete noKey["x-molis-work-idempotency-key"];
  const missingKey = await rawPost(validBody, noKey);
  assert.equal(missingKey.status, 400);
  await missingKey.text();
  assert.deepEqual(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID), before);
  const failed = await post({ ...file, content: "" }, "failed-import-retry");
  assert.equal(failed.status, 400, "a document with nothing to import was a 422; no kind stands for 422, so it is the caller's mistake (400)");
  await failed.text();
  const recovered = await post(file, "failed-import-retry");
  assert.equal(recovered.status, 201, "a failed attempt must release its mutation key for a corrected retry");
  await recovered.text();
  assert.equal(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID).length, before.length + 1);
});

test("external document snapshots preserve exact old versions and isolate the same source by project", async t => {
  const { store, library, body, get, directory } = await fixture(t);
  // The other project needs only a root row for the library's 成果 to name it; since batch 109-1 Goals keeps the one board of its library's
  // own project, so the root is written as the projects module writes it rather than through a second board.
  writeProjectRoot(store.db, "other-project", "2026-09-22T00:00:00.000Z");
  let document: ImportedArtifactDocument = {
    source: "notion", source_id: "a1b2c3-source", source_url: "https://www.notion.so/a1b2c3-source",
    title: "来源文档", content: "第一次读取的正文", format: "markdown", warnings: [],
  };
  const observed: Array<{ source: string; url: string }> = [];
  const ports: ArtifactDocumentImportPorts = {
    projectId: DEMO_PROJECT_ID, actorId: "fixture-owner", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "/projects/current", artifacts: library.artifacts,
    assets: libraryAssets(directory), externalSources: [document.source],
    readExternal: async input => { observed.push(input); return { ...document, warnings: [...document.warnings] }; },
    readHtml: () => { throw new Error("external imports must not read HTML files"); },
  };
  const input = { source: "notion", url: document.source_url };
  const first = await importArtifactDocument(input, ports);
  assert.equal(first.text_available, true); // QEA-28: external snapshots use the same result contract.
  const original = library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, first)!;
  assert.ok(first.url.startsWith("/projects/current/artifacts/"));
  assert.deepEqual(observed, [input]);
  assert.equal((original.metadata as Record<string, unknown>).source_url, document.source_url);
  assert.deepEqual(await importArtifactDocument(input, ports), reusing(first));
  document = { ...document, source_url: "https://www.notion.so/renamed-page-a1b2c3-source?share=copy" };
  const alias = await importArtifactDocument({ ...input, url: document.source_url }, ports);
  assert.deepEqual(alias, reusing(first), "a different URL for the same source and content must reuse the saved snapshot");
  assert.equal(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID).length, 1);
  assert.deepEqual(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, first), original, "alias imports must preserve the original version and provenance");
  const originalPath = `/artifacts/versions/${first.version_uuid}`;
  assert.match(await (await get(originalPath)).text(), /href="https:\/\/www\.notion\.so\/a1b2c3-source"[^>]*>打开来源文档<\/a>/);
  document = { ...document, content: "第二次读取的正文", title: "来源文档更新" };
  const second = await importArtifactDocument(input, ports);
  assert.equal(second.artifact_id, first.artifact_id);
  assert.equal(second.version, 2);
  assert.equal(second.reused, false);
  assert.deepEqual(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, first), original);
  const latest = library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, second)!;
  assert.equal((body(second)!.payload as Record<string, unknown>).content, "第二次读取的正文");
  assert.equal(latest.supersedes_version, 1);
  assert.deepEqual(library.artifacts.query.latestArtifactVersion(DEMO_PROJECT_ID, first.artifact_id), latest);
  assert.deepEqual(library.artifacts.query.listArtifactVersions(DEMO_PROJECT_ID, first.artifact_id), [original, latest]);

  const other = await importArtifactDocument(input, { ...ports, projectId: "other-project", routePrefix: "/projects/other" });
  assert.notEqual(other.artifact_id, first.artifact_id);
  assert.equal(other.version, 1);
  assert.ok(other.url.startsWith("/projects/other/artifacts/"));
  assert.equal(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, other), null);
  assert.equal(library.artifacts.query.getArtifactVersion("other-project", first), null);
  const dynamic = await importArtifactDocument(
    { source: "custom-wiki", url: "https://wiki.example.com/page-1" },
    {
      ...ports,
      externalSources: ["custom-wiki"],
      readExternal: async req => ({
        source: req.source, source_id: "wiki-1", source_url: req.url,
        title: "Dynamic Wiki", content: "Dynamic external source content", format: "markdown", warnings: [],
      }),
    },
  );
  assert.equal(dynamic.version, 1);
  assert.equal(dynamic.title, "Dynamic Wiki");
  await assert.rejects(
    importArtifactDocument({ source: "unregistered-wiki", url: "https://wiki.example.com/page-2" }, { ...ports, externalSources: ["custom-wiki"] }),
    { code: "artifacts.document.source_invalid" },
  );
  const beforeFailure = library.artifacts.query.listArtifacts(DEMO_PROJECT_ID);
  const permissionDenied = new Error("fixture provider denied permission");
  await assert.rejects(importArtifactDocument(input, { ...ports, readExternal: async () => { throw permissionDenied; } }), error => error === permissionDenied);
  assert.deepEqual(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID), beforeFailure);

  // Stored metadata may come from an older producer; both display surfaces must
  // treat it as data even when the current external adapters validate their URLs.
  for (const sourceUrl of ["javascript:alert('unsafe')", "data:text/html,<script>alert('unsafe')</script>", "file:///tmp/private.txt"]) {
    document = { ...document, source_id: sourceUrl, source_url: sourceUrl, content: "非 HTTP 来源仍可阅读正文" };
    const unsafe = await importArtifactDocument(input, ports);
    const unsafePath = `/artifacts/versions/${unsafe.version_uuid}`;
    for (const extraHeaders of [{}, { "x-molis-work-fragment": "frame-block" }] as Array<Record<string, string>>) {
      const response = await get(unsafePath, extraHeaders);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.match(html, /非 HTTP 来源仍可阅读正文/);
      assert.doesNotMatch(html, /class="artifact-document-source"|>打开来源文档<\/a>/);
      assert.doesNotMatch(html, /href="(?:javascript:|data:|file:)/i);
    }
  }
});

test("a declared document source named file keeps its snapshot separate from an uploaded file", async t => {
  const { library, directory } = await fixture(t);
  const source_id = "shared-id", source = "file", url = "https://example.org/doc";
  const ports: ArtifactDocumentImportPorts = {
    projectId: DEMO_PROJECT_ID, actorId: "fixture-owner", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "/projects/current",
    artifacts: library.artifacts, assets: libraryAssets(directory), externalSources: [source],
    readHtml: () => { throw Error("no HTML in this fixture"); },
    readExternal: async () => ({ source, source_id, source_url: url, title: "Catalog document", content: "Remote", format: "text", warnings: [] }),
  };
  const local = { source, source_id, filename: "note.txt", content: "Local" };
  const uploaded = await importArtifactDocument(local, ports);
  const remote = await importArtifactDocument({ source, url }, ports);
  assert.notEqual(remote.artifact_id, uploaded.artifact_id);
  assert.deepEqual(await importArtifactDocument(local, ports), reusing(uploaded));
  assert.deepEqual(await importArtifactDocument({ source, url }, ports), reusing(remote));
});

test("different local files with the same filename never overwrite the earlier snapshot", async t => {
  const { library, post, get } = await fixture(t);
  const filename = "同名导出.md";
  const firstResponse = await post({ source: "file", filename, content: "第一个文件正文" });
  assert.equal(firstResponse.status, 201);
  const first = await firstResponse.json() as { version_uuid: string; artifact_id: string; version: number; url: string };
  const original = library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, first);
  const secondResponse = await post({ source: "file", filename, content: "第二个文件正文" });
  assert.equal(secondResponse.status, 201);
  const second = await secondResponse.json() as { version_uuid: string; artifact_id: string; version: number; url: string };
  assert.notEqual(first.artifact_id, second.artifact_id);
  assert.equal(first.version, 1);
  assert.equal(second.version, 1);
  assert.deepEqual(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, first), original);
  const firstHtml = await (await get(first.url)).text();
  assert.match(firstHtml, /第一个文件正文/);
  assert.doesNotMatch(firstHtml, /第二个文件正文/);
  assert.match(await (await get(second.url)).text(), /第二个文件正文/);
});

test("catalog project HTTP imports keep independent snapshots and all read paths stay in the selected project", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-artifact-import-projects-"));
  let server: ReturnType<typeof createMolisWorkWebServer> | undefined;
  t.after(async () => {
    if (server?.listening) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  const alpha = await catalog.createProject({ display_name: "Alpha imports", actor_id: "fixture-user" });
  catalog.addProjectPlugin({ project_id: alpha.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "fixture-user" });
  const beta = await catalog.createProject({ display_name: "Beta imports", actor_id: "fixture-user" });
  catalog.addProjectPlugin({ project_id: beta.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "fixture-user" });
  for (const project of [alpha, beta]) {
    assert.throws(() => catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "artifacts", actor_id: "fixture-user" }),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found");
  }
  // Each project reads its references in its output folder: both set the same folder as their output.
  const outputFolder = join(directory, "shared-output");
  await mkdir(outputFolder, { recursive: true });
  await writeFile(join(outputFolder, "result.txt"), "Explicit configured workspace result");
  for (const project of [alpha, beta]) catalog.changeDirectories({ project_id: project.project_id, actor_id: "fixture-user",
    change: { kind: "set_default", target: { workspace_path: outputFolder } }, expected_revision: catalog.projectDirectories(project.project_id).revision });
  catalog.close();
  server = createMolisWorkWebServer({ homeDirectory: directory, projectRoot: directory, controlToken });
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const content = "PROJECT-ISOLATION-BODY：两个项目各自保存的同一文档";
  const file = { source: "file", filename: "共享输入.md", content };
  const post = (prefix: string) => fetch(origin + prefix + "/api/artifacts/import", {
    method: "POST", headers: { "content-type": "application/json", origin,
      "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify(file),
  });
  const imported: Array<ArtifactImportResult & { prefix: string }> = [];
  for (const project of [alpha, beta]) {
    const prefix = `/projects/${project.project_id}`;
    for (const locator of ["project://result.txt", "result.txt"]) {
      const reference = await fetch(origin + prefix + "/api/project-references/" + encodeURIComponent(locator));
      assert.equal(reference.status, 200);
      assert.equal(await reference.text(), "Explicit configured workspace result");
    }
    for (const locator of ["../result.txt", "https://example.com/result.txt", "file:///etc/passwd"]) {
      const reference = await fetch(origin + prefix + "/api/project-references/" + encodeURIComponent(locator));
      assert.equal(reference.status, 400, locator);
      await reference.text();
    }
    const response = await post(prefix);
    assert.equal(response.status, 201);
    const result = await response.json() as Omit<(typeof imported)[number], "prefix">;
    assert.equal(result.version, 1);
    assert.equal(result.reused, false);
    assert.equal(result.url, `${prefix}/artifacts/versions/${result.version_uuid}`);
    const detail = await fetch(origin + result.url, { headers: { "x-molis-work-fragment": "artifact-workbench" } });
    assert.equal(detail.status, 200);
    const html = await detail.text();
    assert.ok(html.includes(content));
    assert.ok(html.includes(`href="${prefix}/api/artifacts/versions/${result.version_uuid}/export"`));
    const exported = await fetch(`${origin}${prefix}/api/artifacts/versions/${result.version_uuid}/export`);
    assert.equal(exported.status, 200);
    const artifact = await exported.json() as { project_id: string; artifact_id: string; payload: { content: string } };
    assert.equal(artifact.project_id, project.project_id);
    assert.equal(artifact.artifact_id, result.artifact_id);
    assert.equal(artifact.payload.content, content);
    imported.push({ ...result, prefix });
  }
  assert.notEqual(imported[0]!.artifact_id, imported[1]!.artifact_id);
  for (const [own, other] of [[imported[0]!, imported[1]!], [imported[1]!, imported[0]!]]) {
    const foreignPath = `/artifacts/versions/${other.version_uuid}`;
    for (const path of [own.prefix + foreignPath, `${own.prefix}/api${foreignPath}/export`]) {
      const response = await fetch(origin + path, { headers: { "x-molis-work-fragment": "artifact-workbench" } });
      assert.equal(response.status, 404, path);
      assert.ok(!(await response.text()).includes(content), "a foreign exact-version reference must not reveal the document body");
    }
    const response = await post(own.prefix);
    assert.equal(response.status, 200);
    const { prefix: _prefix, ...result } = own;
    assert.deepEqual(await response.json(), reusing(result));
  }
});

test("any file imports as a 成果 with its original bytes and real media type; a text version continues in Pages", async t => {
  // specs/artifact-positioning A3: one import entry for any file; Pages starts documents from a version, not its own import.
  const { library: versions, post, get, origin, headers, projectId, directory } = await fixture(t, { pages: true });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const imageResponse = await post({ source: "file", filename: "封面.png", original_file: { filename: "封面.png", mime: "image/png", data_base64: png.toString("base64") } });
  assert.equal(imageResponse.status, 201);
  const image = await imageResponse.json() as { version_uuid: string };
  const record = versions.artifacts.query.getArtifactVersion(projectId, image)!;
  assert.equal(record.media_type, "image/png");
  assert.equal(record.title, "封面");
  assert.deepEqual(record.origin, { kind: "imported", file_name: "封面.png" });
  const file = await fetch(`${origin}/api/artifacts/versions/${image.version_uuid}/file`, { headers: { "accept-language": "zh" } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "image/png");
  assert.match(file.headers.get("content-disposition") ?? "", /^inline;/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
  const detail = await (await get(`/artifacts/versions/${image.version_uuid}`)).text();
  assert.match(detail, /<img class="file-preview-image"[^>]*src="data:image\/png;base64,/);
  assert.match(detail, /下载原文件/);
  assert.doesNotMatch(detail, /data-artifact-continue/, "Pages cannot start a document from an image");

  const textResponse = await post({ source: "file", filename: "接着写.md", content: "# 接着写\n\n从这一版继续。" });
  const text = await textResponse.json() as { version_uuid: string };
  const textDetail = await (await get(`/artifacts/versions/${text.version_uuid}`)).text();
  assert.match(textDetail, /data-artifact-continue="94020ba8-1177-4976-a21a-f2ee58b702e2"[^>]*>在「文档」继续</);
  const download = await fetch(`${origin}/api/artifacts/versions/${text.version_uuid}/file`);
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.equal(await download.text(), "# 接着写\n\n从这一版继续。");
  // 「从这一版继续」 (A4b): the plugin the person chose starts a new object; Pages reads the file the way it imports files.
  const continued = await fetch(origin + "/api/artifacts/continue", { method: "POST", headers: headers(), body: JSON.stringify({ reference: { version_uuid: text.version_uuid }, plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" }) });
  assert.equal(continued.status, 201, await continued.clone().text());
  const result = await continued.json() as { open: { surface: string; id: string; title: string } };
  assert.deepEqual([result.open.surface, result.open.title], [PAGES_PLUGIN_ID, "接着写"]);
  // Read in the project's own Pages library (batch 107): this single-database server serves no project's plugin routes by name.
  const library = openSqliteConnection(partitionLibraryFile(directory, projectId, PAGES_PLUGIN_ID), { readonly: true });
  try {
    assert.deepEqual(library.prepare("SELECT id FROM pages WHERE title = ?").all("接着写").map(row => (row as { id: string }).id), [result.open.id], "exactly one document, the one that opens");
  } finally { library.close(); }
  const refused = await fetch(origin + "/api/artifacts/continue", { method: "POST", headers: headers(), body: JSON.stringify({ reference: { version_uuid: image.version_uuid }, plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" }) });
  assert.equal(refused.status, 400);
  await refused.text();
});

/** A one-page PDF with a text layer: the lines are drawn in Helvetica, the offsets in the cross-reference table are exact. */
function pdfWith(lines: string[]): Buffer {
  const stream = `BT /F1 14 Tf 72 720 Td 18 TL ${lines.map(line => `(${line}) '`).join(" ")} ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("PMAT-14 a PDF or Word file keeps its original, and the text read out of it is what readers of the 成果 get", async t => {
  const { body, post } = await fixture(t);
  const original = (filename: string, mime: string, bytes: Uint8Array) => ({ source: "file", filename, original_file: { filename, mime, data_base64: Buffer.from(bytes).toString("base64") } });
  const saved = async (input: unknown) => {
    const response = await post(input);
    assert.equal(response.status, 201, await response.clone().text());
    const result = await response.json() as ArtifactImportResult;
    return { result, record: body(result)! };
  };

  const pdf = pdfWith(["Quarterly review notes", "The beta pass code is MW-0042."]);
  const fromPdf = await saved(original("review.pdf", "application/pdf", pdf));
  const pdfPayload = fromPdf.record.payload as { content: string; original_file: { data_base64: string } };
  assert.match(pdfPayload.content, /The beta pass code is MW-0042\./u);
  assert.deepEqual(Buffer.from(pdfPayload.original_file.data_base64, "base64"), pdf, "the original is kept byte for byte");
  const pdfContext = artifactAnalysisContext(fromPdf.record);
  assert.deepEqual(pdfContext.open, { surface: "artifacts", id: artifactVersionPath(fromPdf.record) }, "a version named by reference has a page to open");
  assert.match(pdfContext.content, /beta pass code is MW-0042/u, "a reader gets the text");
  assert.doesNotMatch(pdfContext.content, /data_base64|JVBERi0/u, "never the original's bytes");

  const docx = wordDocument("保留事实：试点在三月开始");
  const fromWord = await saved(original("方案.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx));
  assert.match((fromWord.record.payload as { content: string }).content, /保留事实：试点在三月开始/u);
  assert.match(artifactAnalysisContext(fromWord.record).content, /试点在三月开始/u);

  // A file it cannot read is still imported: the original is kept, the import says so, and its text is empty, so project
  // knowledge lists it by its name and sends it to no model (PMAT-44).
  const broken = await saved(original("scan.pdf", "application/pdf", Buffer.from("%PDF-1.4\nnot really a pdf\n%%EOF\n", "latin1")));
  assert.equal((broken.record.payload as { content: string }).content, "");
  assert.deepEqual(broken.result.warnings, [{ owner: "workbench", key: "workbench.import.warning-unreadable" }]);
  assert.equal(artifactAnalysisContext(broken.record).content, "");
});

test("PMAT-47 Office, OpenDocument, EPUB and RTF files are read as Markdown; an image is recognized, or the import says why not; audio and video keep only the original", async t => {
  const { body, post } = await fixture(t);
  const imported = async (filename: string, mime: string, bytes: Uint8Array) => {
    const response = await post({ source: "file", filename, original_file: { filename, mime, data_base64: Buffer.from(bytes).toString("base64") } });
    assert.equal(response.status, 201, await response.clone().text());
    const result = await response.json() as ArtifactImportResult;
    return { warnings: result.warnings, content: (body(result)!.payload as { content: string }).content };
  };
  const sheet = await imported("价目.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx([["型号", "价格"], ["TP-2", "1299"]]));
  assert.match(sheet.content, /\| 型号 \| 价格 \|\n\| --- \| --- \|\n\| TP-2 \| 1299 \|/u, "a sheet is a Markdown table");
  assert.deepEqual(sheet.warnings, []);
  assert.match((await imported("复盘.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", pptx("第四季度重点：仓库扩容"))).content, /第四季度重点：仓库扩容/u);
  const text = await imported("制度.odt", "application/vnd.oasis.opendocument.text", odt("值班制度", "夜班每两周轮换一次。"));
  assert.match(text.content, /^# 值班制度\n\n夜班每两周轮换一次。$/u, "a heading stays a heading, with no front matter or HTML");
  assert.match((await imported("手册.epub", "application/epub+zip", epub("保修", "背包保修三年。"))).content, /# 保修\n\n背包保修三年。/u);
  assert.match((await imported("说明.rtf", "application/rtf", rtf("退款说明", "七天内原路退回。🙂"))).content, /退款说明\n\n七天内原路退回。🙂/u);
  for (const [filename, mime, sample, words] of [["复盘.doc", "application/msword", "report.doc", /报价改为一万二元/u], ["台账.xls", "application/vnd.ms-excel", "ledger.xls", /上海分公司\t1234\.5/u],
    ["评审.ppt", "application/vnd.ms-powerpoint", "deck.ppt", /讲稿：先说结论/u]] as const) {
    const old = await imported(filename, mime, office97(sample));
    assert.match(old.content, words);
    assert.deepEqual(old.warnings, []);
  }
  for (const [filename, stream, key] of [["加密.xlsx", "EncryptedPackage", "workbench.import.warning-office-locked"], ["九五.ppt", "PP40", "workbench.import.warning-office-too-old"]] as const) {
    const refused = await imported(filename, "application/octet-stream", compoundFile({ [stream]: Buffer.alloc(64) }));
    assert.deepEqual(refused, { content: "", warnings: [{ owner: "workbench", key }] });
  }
  // A blank image has nothing to recognize; where the macOS helper is missing the import says that instead. Either way the
  // original is kept with no text and the warning says what agents can see.
  const image = await imported("空白.png", "image/png", blankPng());
  assert.equal(image.content, "");
  assert.equal(image.warnings.length, 1);
  const warning = image.warnings[0];
  assert.ok(warning && "key" in warning && warning.owner === "workbench");
  assert.ok(["workbench.import.warning-empty-image", "workbench.import.warning-ocr-unavailable"].includes(warning.key), warning.key);
  // Batch 112: audio and video are kept as originals only, on every platform; nothing transcribes them.
  for (const [filename, mime] of [["会议.m4a", "audio/mp4"], ["演示.mov", "video/quicktime"]]) {
    const media = await imported(filename, mime, Buffer.from("not really media"));
    assert.equal(media.content, "");
    assert.deepEqual(media.warnings, [{ owner: "workbench", key: "workbench.import.warning-media-original-only" }]);
  }
});

// Onboarding limits (user 2026-10-22, ONB-LIM-01): an original over the inline 6 MB is sent as the raw body, offered to the 成果库 by
// the Host, kept as the 成果库's own asset for the version (batch 111-3b), and handed back whole; without an offered file an import without
// bytes is refused.
test("ONB-LIM-01 an original over 6 MB is kept as the version's own asset, named in its body by digest, and downloads whole", async t => {
  const { body, post, origin, directory, headers } = await fixture(t);
  const bytes = Buffer.alloc(7_000_001, 7); bytes.write("%PDF-1.4 not really", 0);
  const raw = { ...headers(), "content-type": "application/octet-stream", "x-molis-work-filename": encodeURIComponent("大文件.bin") };
  const response = await fetch(origin + "/api/artifacts/import/original", { method: "POST", headers: raw, body: bytes });
  assert.equal(response.status, 201, await response.clone().text());
  const imported = await response.json() as { version_uuid: string; artifact_id: string; version: number; reused: boolean };
  const artifact = body(imported);
  const original = (artifact!.payload as { original_file: Record<string, unknown> }).original_file;
  assert.equal(original.data_base64, undefined, "the bytes are not in the version's body");
  assert.equal(original.size_bytes, bytes.length);
  assert.equal(original.sha256, createHash("sha256").update(bytes).digest("hex"));
  const assets = openAssetBlobStore(directory), asset = libraryOriginalUuid(DEMO_PROJECT_ID, imported.version_uuid), kept = assets.record(asset);
  assert.deepEqual(kept && [kept.owner, kept.partition_id, kept.object_id, kept.media_type, kept.sha256, kept.size, kept.local],
    ["system.artifacts", DEMO_PROJECT_ID, imported.artifact_id, "application/octet-stream", original.sha256, bytes.length, true]);
  assert.ok(Buffer.from(assets.bytesSync(asset)).equals(bytes));
  const file = await fetch(`${origin}/api/artifacts/versions/${imported.version_uuid}/file`, { headers: { "accept-language": "zh" } });
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  // The same bytes again reuse the version; a small one through the same route stays inline.
  const again = await fetch(origin + "/api/artifacts/import/original", { method: "POST", headers: { ...raw, "x-molis-work-idempotency-key": randomUUID() }, body: bytes });
  assert.equal(((await again.json()) as { reused: boolean }).reused, true);
  assert.equal(assets.record(asset)?.kept_at, kept!.kept_at, "reusing the version keeps the original it has");
  const small = await fetch(origin + "/api/artifacts/import/original", { method: "POST", headers: { ...headers(), "content-type": "application/octet-stream", "x-molis-work-filename": "small.bin" }, body: Buffer.from("tiny") });
  const smallVersion = await small.json() as { version_uuid: string };
  assert.equal((body(smallVersion)!.payload as { original_file: { data_base64: string } }).original_file.data_base64, Buffer.from("tiny").toString("base64"));
  assert.equal(assets.record(libraryOriginalUuid(DEMO_PROJECT_ID, smallVersion.version_uuid)), null, "an original up to 6 MB stays in the body");
  // An original that is no longer kept is not handed out as anything else: the download is refused.
  assets.release("system.artifacts", [asset]);
  const gone = await fetch(`${origin}/api/artifacts/versions/${imported.version_uuid}/file`, { headers: { "accept-language": "zh" } });
  assert.equal(((await gone.json()) as { code: string }).code, "actions.subject_unavailable");
  // No file offered: an original without its bytes is refused, whoever asks.
  const refused = await post({ source: "file", filename: "x.bin", original_file: { filename: "x.bin", mime: "application/octet-stream" } });
  assert.equal(refused.status, 400);
  assert.equal(((await refused.json()) as { code: string }).code, "artifacts.document.original_not_offered");
  // A name with a path in it is refused before anything is read.
  const named = await fetch(origin + "/api/artifacts/import/original", { method: "POST", headers: { ...headers(), "content-type": "application/octet-stream", "x-molis-work-filename": encodeURIComponent("../x.bin") }, body: Buffer.from("x") });
  assert.equal(named.status, 400);
});

test("Decision 91: imported text goes to the version whole, inline and through the raw upload route", async t => {
  const { body, post, origin, headers } = await fixture(t);
  const line = "\r\n  一行正文，含缩进。";
  const inline = "开头" + line.repeat(110_000) + "\n\n末尾 🟢";
  assert.ok(Buffer.byteLength(inline) > 2 * 1024 * 1024);
  const raw = inline.repeat(3);
  assert.ok(Buffer.byteLength(raw) > 6 * 1024 * 1024);
  const input = { source: "file", filename: "inline.md", content: inline };
  const attached = { ...input, filename: "attached.md", original_file: { filename: "attached.md", mime: "text/markdown", data_base64: Buffer.from(inline).toString("base64") } };
  for (const [upload, expected] of [[() => post(input), inline], [() => post(attached), inline],
    [() => fetch(`${origin}/api/artifacts/import/original`, { method: "POST", headers: { ...headers(), "content-type": "text/plain", "x-molis-work-filename": "raw.txt" }, body: raw }), raw]] as const) {
    const response = await upload();
    assert.equal(response.status, 201, await response.clone().text());
    const imported = await response.json() as ArtifactImportResult;
    const record = body(imported)!;
    assert.ok((record.payload as { content: string }).content === expected, "saved content includes the exact line endings and final paragraph");
    assert.deepEqual(imported.warnings, []);
  }
});

test("ONB-LIM-01 a deleted offered original or a directory is refused with no saved Artifact", async t => {
  const { library, directory } = await fixture(t);
  const removed = join(directory, "removed.bin");
  await writeFile(removed, "original bytes"); await rm(removed);
  const input = { source: "file", filename: "original.bin", original_file: { filename: "original.bin", mime: "application/octet-stream" } };
  const previous = library.artifacts.query.listArtifacts(DEMO_PROJECT_ID);
  for (const offeredPath of [removed, directory]) {
    await assert.rejects(importLocalArtifactDocument(input, {
      projectId: DEMO_PROJECT_ID, actorId: "fixture-owner", ownerActorId: LOCAL_PERSON_ACTOR_ID,
      routePrefix: "/projects/current", artifacts: library.artifacts, offeredPath,
    }), error => {
      assert.ok(error instanceof ActionError);
      assert.deepEqual([error.code, error.text_key, actionHttpStatus(error)], [
        "artifacts.document.original_not_offered", "workbench.artifacts.error.original-missing", 400,
      ]);
      return true;
    });
    assert.deepEqual(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID), previous, "an unavailable original saves nothing");
  }
});

// S-55: the 成果库 reads a file the Host was given only from the call's trusted context; nothing in a request names one for it.
test("S-55 an import reads no file the request names: a path header, a body field or a digest that is not one is refused", async t => {
  const { post, origin, headers, directory } = await fixture(t);
  const secret = join(directory, "secret.txt"); await writeFile(secret, "SECRET");
  const named = await fetch(origin + "/api/artifacts/import", { method: "POST", headers: { ...headers(), "sec-molis-work-original-path": encodeURIComponent(secret) },
    body: JSON.stringify({ source: "file", filename: "secret.bin", original_file: { filename: "secret.bin", mime: "application/octet-stream" } }) });
  assert.equal(named.status, 400);
  assert.equal(((await named.json()) as { code: string }).code, "artifacts.document.original_not_offered");
  const field = await post({ source: "file", filename: "secret.bin", original_file: { filename: "secret.bin", mime: "application/octet-stream", path: secret } });
  assert.equal(field.status, 400, "a path in the input is not a field the import takes");
});

/**
 * An asset store that keeps the bodies an import puts and counts the originals without reading their streams, answering that it kept `next`:
 * for originals too big to write in a test.
 */
function countingAssets(next: { sha256: string; size_bytes: number }): LibraryAssetWriter & { bodies: Map<string, Uint8Array>; originals: string[]; next: typeof next } {
  const bodies = new Map<string, Uint8Array>(), originals: string[] = [];
  const assets = { bodies, originals, next, release() {},
    async put(input: Parameters<LibraryAssetWriter["put"]>[0], write: Parameters<LibraryAssetWriter["put"]>[1]) {
      await write.beforeEffect();
      if (input.content instanceof Uint8Array) {
        bodies.set(input.asset_uuid, input.content);
        return { sha256: createHash("sha256").update(input.content).digest("hex"), size: input.content.byteLength };
      }
      originals.push(input.asset_uuid);
      return { sha256: assets.next.sha256, size: assets.next.size_bytes };
    } };
  return assets;
}

// A file too big to hold in memory (review 2026-10-22): the original is still kept whole as an asset and the import says its text was
// not read, instead of failing on Node's 2 GiB read limit.
test("ONB-LIM-08 an original over 2 GB is kept whole without its text, and the import says so instead of failing", async t => {
  const { library } = await fixture(t);
  const stored = { sha256: "a".repeat(64), size_bytes: 3_000_000_000 };
  let readText = 0;
  const assets = countingAssets(stored);
  // The fake store counts the original without reading its bytes.
  const unread = () => (async function* (): AsyncGenerator<Uint8Array> { assert.fail("the fake store does not read the stream"); })();
  const ports: ArtifactDocumentImportPorts = {
    projectId: DEMO_PROJECT_ID, actorId: "fixture-owner", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "/projects/current", artifacts: library.artifacts, assets,
    readExternal: async () => { throw new Error("a file import reads no external document"); },
    readHtml: () => { throw new Error("a file import of a video reads no HTML"); },
    readFileText: async () => { readText++; return { text: "never", warnings: [] }; },
    offered: { size_bytes: stored.size_bytes, hash: async () => stored, stream: unread,
      read: async () => { throw Object.assign(new RangeError("File size (3000000000) is greater than 2 GiB"), { code: "ERR_FS_FILE_TOO_LARGE" }); } },
  };
  const result = await importArtifactDocument({ source: "file", filename: "报告.pdf", original_file: { filename: "报告.pdf", mime: "application/pdf" } }, ports);
  assert.equal(readText, 0, "no text is read from bytes the Host could not hold");
  assert.equal(result.text_available, false); // QEA-28: an original-only result remains successful without claiming text.
  assert.deepEqual(result.warnings, [{ owner: "workbench", key: "workbench.import.warning-original-too-big" }]);
  const body = JSON.parse(Buffer.from(assets.bodies.get(libraryBodyUuid(DEMO_PROJECT_ID, result.version_uuid))!).toString()) as { original_file: Record<string, unknown> };
  assert.deepEqual([body.original_file.sha256, body.original_file.size_bytes], [stored.sha256, stored.size_bytes]);
  assert.deepEqual(assets.originals, [libraryOriginalUuid(DEMO_PROJECT_ID, result.version_uuid)]);
  // B112-08: streamed media are saved exactly once, without re-reading the original.
  for (const [filename, mime, size] of [["录像.mov", "application/octet-stream", 3_000_000_000], ["录音", "audio/wav", 7_000_000]] as const) {
    const before = assets.originals.length;
    assets.next = { ...stored, size_bytes: size };
    const media = await importArtifactDocument({ source: "file", filename, original_file: { filename, mime } }, {
      ...ports, offered: { size_bytes: size, hash: async () => ({ ...stored, size_bytes: size }), stream: unread,
        read: async () => assert.fail("media must never be read for extraction") },
    });
    assert.equal(assets.originals.length - before, 1); assert.equal(media.text_available, false);
    assert.deepEqual(media.warnings, [{ owner: "workbench", key: "workbench.import.warning-media-original-only" }]);
  }
});

test("document import preserves connected and extracted text beyond the former 2 MiB cap", async t => {
  const { library, body, directory } = await fixture(t);
  const text = "保留原文 🟢\n".repeat(150_000) + "last line";
  assert.ok(Buffer.byteLength(text) > 2 * 1024 * 1024);
  const ports: ArtifactDocumentImportPorts = {
    projectId: DEMO_PROJECT_ID, actorId: "fixture-owner", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "/projects/current", artifacts: library.artifacts,
    assets: libraryAssets(directory), externalSources: ["notion"],
    readExternal: async ({ source, url }) => ({ source, source_id: "fixture", source_url: url, title: "Connected document", content: text, format: "markdown", warnings: [] }),
    readHtml: () => assert.fail("no HTML file"),
    readFileText: async () => ({ text, warnings: [] }),
  };
  for (const input of [
    { source: "notion", url: "https://www.notion.so/fixture" },
    { source: "file", filename: "original.pdf", original_file: { filename: "original.pdf", mime: "application/pdf", data_base64: Buffer.from("PDF original").toString("base64") } },
  ]) {
    const imported = await importArtifactDocument(input, ports);
    assert.equal(imported.text_available, true);
    assert.deepEqual(imported.warnings, []);
    const record = body(imported)!;
    assert.ok((record.payload as { content: string }).content === text);
  }
});

test("F-modules-server-07 R-05 large offered originals (>6 MiB) do not persist to disk before beforeSave or after abort", async t => {
  const { library, directory } = await fixture(t);
  for (const mode of ["revoke", "abort"] as const) {
    let read = 0;
    const controller = new AbortController();
    const ports: ArtifactDocumentImportPorts = {
      projectId: DEMO_PROJECT_ID, actorId: "fixture-owner", ownerActorId: LOCAL_PERSON_ACTOR_ID,
      routePrefix: "/projects/current", artifacts: library.artifacts, assets: libraryAssets(directory),
      signal: controller.signal,
      beforeSave: async () => {
        if (mode === "abort") controller.abort();
        else throw new Error("revoked before save");
      },
      readExternal: async () => { throw new Error("unused"); },
      readHtml: () => { throw new Error("unused"); },
      readFileText: async () => ({ text: "extracted body", warnings: [] }),
      offered: {
        size_bytes: 7_000_000,
        read: async () => Buffer.from("extracted body"),
        hash: async () => { read += 1; return assert.fail("unexpected hashing"); },
        stream: () => { read += 1; return assert.fail("unexpected keeping"); },
      },
    };
    await assert.rejects(
      importArtifactDocument({ source: "file", filename: "large.pdf", original_file: { filename: "large.pdf", mime: "application/pdf" } }, ports),
      mode === "abort" ? { name: "AbortError" } : /revoked before save/,
    );
    assert.equal(read, 0, `${mode}: the original is not read through before beforeSave/abort completes`);
    assert.deepEqual(openAssetBlobStore(directory).bytesByOwner(), [], `${mode}: nothing is kept`);
  }
});

test("an import's assets survive only a successful registration, and a failed import of a file leaves an import of the same file that follows it its assets", async t => {
  const { library, body, directory } = await fixture(t);
  const input = { source: "file", filename: "clip.mov", original_file: { filename: "clip.mov", mime: "video/quicktime" } };
  const bytes = Buffer.alloc(6_000_001, 42), path = join(directory, "clip.mov");
  await writeFile(path, bytes);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const { createReadStream } = await import("node:fs");
  const offered = { size_bytes: bytes.length, read: async () => assert.fail("media is not read for its text"),
    hash: async () => ({ sha256: digest, size_bytes: bytes.length }), stream: () => createReadStream(path) };
  const assets = openAssetBlobStore(directory), kept = () => assets.bytesByOwner().map(row => [row.owner, row.bytes]);
  const ports: ArtifactDocumentImportPorts = {
    projectId: DEMO_PROJECT_ID, actorId: "owner", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "", artifacts: library.artifacts,
    assets: libraryAssets(directory), readExternal: async () => assert.fail(), readHtml: () => assert.fail(), offered,
  };
  const fail = { ...ports.artifacts, commands: { ...ports.artifacts.commands, registerVersion() { throw new Error("registration failed"); } } };
  await assert.rejects(importArtifactDocument(input, { ...ports, artifacts: fail }), /registration failed/);
  assert.deepEqual(kept(), [], "a failed registration lets go of the original and the body it put");
  // A failed import of the same file, started first, lets go of what it put; the import that follows registers the same assets and keeps them.
  // That the two take turns, rather than happening to run in this order, is checked on `withLibraryLine` in tests/artifacts-library-body.test.ts.
  const pause = () => { const ready = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>(); let checks = 0;
    return { ready, resume, beforeSave: async () => { if (++checks === 4) { ready.resolve(); await resume.promise; } } }; };
  const failing = pause(), succeeding = pause();
  const late = importArtifactDocument(input, { ...ports, artifacts: fail, beforeSave: failing.beforeSave });
  await failing.ready.promise;
  const pending = importArtifactDocument(input, { ...ports, beforeSave: succeeding.beforeSave });
  failing.resume.resolve();
  await assert.rejects(late, /registration failed/);
  await succeeding.ready.promise;
  succeeding.resume.resolve();
  const saved = await pending;
  const original = assets.record(libraryOriginalUuid(DEMO_PROJECT_ID, saved.version_uuid));
  assert.deepEqual(original && [original.sha256, original.size, original.local], [digest, bytes.length, true]);
  assert.ok(assets.record(libraryBodyUuid(DEMO_PROJECT_ID, saved.version_uuid))?.local);
  assert.deepEqual((body(saved)!.payload as { original_file: unknown }).original_file, { filename: "clip.mov", mime: "video/quicktime", sha256: digest, size_bytes: bytes.length });
  const { made_version_uuid: _made, ...kept_as } = saved as typeof saved & { made_version_uuid?: string };
  assert.deepEqual(await importArtifactDocument(input, ports), { ...kept_as, reused: true }, "nothing was made, so there is nothing to take back");
  // Cancelled at its last check, an import of new content keeps nothing.
  const before = kept(), controller = new AbortController(), changed = Buffer.from(bytes);
  changed[0] = 1;
  await writeFile(path, changed);
  const changedDigest = createHash("sha256").update(changed).digest("hex");
  let passes = 0;
  await assert.rejects(importArtifactDocument(input, { ...ports, offered: { ...offered, hash: async () => ({ sha256: changedDigest, size_bytes: changed.length }) },
    signal: controller.signal, beforeSave() { if (++passes === 4) controller.abort(); } }), { name: "AbortError" });
  assert.deepEqual(kept(), before);
  // A file that changed after it was hashed is not kept under a version that names other bytes.
  await assert.rejects(importArtifactDocument(input, { ...ports, offered: { ...offered, hash: async () => ({ sha256: "b".repeat(64), size_bytes: changed.length }) } }),
    { code: "artifacts.document.original_invalid" });
  assert.deepEqual(kept(), before);
});

test("TSV empty edge fields survive import and original files keep their own identity", async t => {
  const { library, body, directory } = await fixture(t);
  const ports = { projectId: DEMO_PROJECT_ID, actorId: "owner", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "", artifacts: library.artifacts };
  const text = "\tA\tB\nrow\t1\t";
  const file = (filename: string, bytes: string) => ({ filename, mime: "text/plain", data_base64: Buffer.from(bytes).toString("base64") });
  const result = await runWithMolisWorkHome(directory, () => importLocalArtifactDocument({ source: "file", filename: "table.tsv", original_file: file("table.tsv", text) }, ports));
  const record = body(result)!;
  assert.equal((record.payload as { content: string }).content, text);
  const add = (tail: string) => runWithMolisWorkHome(directory, () => importLocalArtifactDocument({ source: "file", filename: "same.txt", content: "shared excerpt", original_file: file("same.txt", "shared excerpt" + tail) }, ports));
  assert.notEqual((await add("A")).artifact_id, (await add("B")).artifact_id);
});

test("RAC-891 a document import takes only the ways of connecting its integration declares: Feishu's CLI login yes, Notion's no", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-import-methods-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  for (const service of ["feishu", "notion", "google-drive", "github"]) await startService(home, service);
  const made = withConnectorConnections(home, store => ({
    feishuCli: store.saveCli({ serviceId: "feishu", displayName: "飞书 CLI", externalId: "feishu-user", accountLabel: "feishu-user" }).connection_id,
    notionCli: store.saveCli({ serviceId: "notion", displayName: "Notion CLI", externalId: "notion-user", accountLabel: "notion-user" }).connection_id,
    notionToken: store.createToken({ serviceId: "notion", displayName: "Notion", token: "notion-token" }).connection_id,
    notionOauth: store.createToken({ serviceId: "notion", displayName: "Notion OAuth", token: "notion-oauth", authMethod: "oauth" }).connection_id,
    driveToken: store.createToken({ serviceId: "google-drive", displayName: "Drive", token: "drive-token" }).connection_id,
    githubToken: store.createToken({ serviceId: "github", displayName: "GitHub", token: "github-token" }).connection_id,
  }));
  const taken = new Set((await documentImportConnections(home, PERSONAL_SPACE_PROJECT_ID)).map(row => row.connection_id));
  assert.deepEqual([made.feishuCli, made.notionToken, made.notionOauth, made.driveToken].filter(id => !taken.has(id)), [], "what the imports declare is taken");
  assert.deepEqual([made.notionCli, made.githubToken].filter(id => taken.has(id)), [], "a way no import declares, or a service no import reads, is not");
});

// RAC-2426 (T-119 review): the document import's sources are the Home registry's declarations, not the Host build's snapshot. The
// closed loop goes through the real `artifacts.import.sources` action in a project of the target Home, with a different default Home
// standing in: a package attached in this Home that declares a document_import integration appears, its connection becomes a
// candidate, and both leave when it is detached. The built-in sources stay either way.
test("RAC-2426 the document import reads the Home registry's document_import integrations through the action, and a detached package leaves", async _t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-document-registry-"));
  const otherHome = await mkdtemp(join(tmpdir(), "molis-work-document-registry-default-"));
  const before = process.env.MOLIS_WORK_HOME;
  let host: MolisWorkLocalHost | undefined;
  try {
    await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
    await new MolisWorkLocalHost({ homeDirectory: otherHome, completeText: null }).close();
    // The default Home is not the one the project lives in: a port that ignored its argument would read this one and see no package.
    process.env.MOLIS_WORK_HOME = otherHome;
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const project = await catalog.createProject({ display_name: "Registry imports", actor_id: "fixture-user" });
    catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "fixture-user" });
    // PG-077: Artifacts is a platform provider; the project needs no plugin opt-in.
    catalog.close();
    host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    const client = typedActionClient(host.actionClient(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id })));
    const caller = { actor_id: "fixture-user", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["artifacts:read"] };
    const sources = async () => client.invoke(caller, artifactsActions.importSources, {});
    for (const service of ["notion", "feishu", "lark", "google-drive"]) await startService(home, service, project.project_id);
    const beforeAttach = await sources();
    assert.deepEqual(["notion", "feishu", "lark", "google-docs"].filter(source => !Object.hasOwn(beforeAttach.sources, source)), [],
      "the built-in document sources are listed by the action");
    assert.equal(Object.hasOwn(beforeAttach.sources, "docimport"), false, "no package declares it before it is attached");
    const registry = await homeIntegrationRegistry(home);
    const service = { service_id: "docimport-service", title: "Doc import fixture", group_id: "work" as const, summary: "A document source a package declares",
      origins: ["https://docs.example.test"],
      auth_kind: "token" as const, auth: { methods: [{ kind: "token" as const, label: "Doc import token" }] }, capabilities: [{ label: "文档导入", fulfillment: "live" as const }] };
    const manifest = { plugin_uuid: "57250966-d199-42e1-a09f-b72ec28a0062", name: "Doc import fixture",
      publisher: { publisher_id: "io.example" },
      entrypoints: [{ deployment: "local" as const, entrypoint: "./plugin.mjs" }],
      permissions: [
        { permission: "storage:private", reason: "保存这个插件自己的数据" },
        { permission: "connections:use", reason: "通过已连接账号读取外部文档" },
      ], capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, runtime: { scope: "home" as const }, connection_services: [service],
      integrations: [{ integration_id: "docimport", kind: "document_import" as const, service_id: "docimport-service", document_source: "docimport", connection_methods: ["token" as const] }] };
    const readerContribution = {
      documents: {
        docimport: {
          async read({ url }: { url: string }) {
            return { source_id: "docimport-1", source_url: url, title: "Doc import fixture doc", content: "Imported from docimport fixture", format: "markdown" as const, warnings: [] };
          },
        },
      },
    };
    const instanceOpts = { contribution: () => readerContribution, granted: (permission: string) => permission === "connections:use" };
    assert.equal(await registry.attach(serviceInstance(manifest, "fixture-docimport-install", instanceOpts)), true);
    const personalOnly = await sources();
    assert.equal(Object.hasOwn(personalOnly.sources, "docimport"), false);
    assert.ok(!personalOnly.offered.some(row => row.source === "docimport"));
    const instance = serviceInstance(manifest, "fixture-docimport-install", { partitionId: project.project_id, ...instanceOpts });
    assert.ok(registry.attach(instance));
    const attached = await sources();
    assert.ok(attached.offered.some(row => row.source === "docimport" && row.problem === undefined));
    assert.equal(attached.sources.docimport, false, "the attached package's source is listed by the action, with no connection yet");
    const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "docimport-service", displayName: "Doc import", token: "docimport-token" }).connection_id);
    const connected = await sources();
    assert.equal(connected.sources.docimport, true, "its connection and live reader make the source ready");
    assert.deepEqual(connected.connections.filter(row => row.connection_id === connection).map(row => row.service_id), ["docimport-service"],
      "and the action lists the attached service's connection as a candidate");
    const writeCaller = { ...caller, permissions: ["artifacts:read", "artifacts:write", "connectors:document:read", "connections:use"] };
    const imported = await client.invoke(writeCaller, artifactsActions.importExternal, {
      source: "docimport", url: "https://docs.example.test/fixture-1", connection_id: connection,
    });
    assert.equal(imported.title, "Doc import fixture doc");
    registry.detach(manifest.plugin_uuid, instance);
    const detached = await sources();
    assert.ok(!detached.offered.some(row => row.source === "docimport"));
    assert.equal(Object.hasOwn(detached.sources, "docimport"), false, "a detached package's source leaves the action's list");
    assert.deepEqual(detached.connections.filter(row => row.connection_id === connection), [], "and its connection is no candidate");
    assert.deepEqual(["notion", "feishu", "lark", "google-docs"].filter(source => !Object.hasOwn(detached.sources, source)), [],
      "the built-in sources stay after the package leaves");
  } finally {
    if (before === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = before;
    await host?.close();
    await rm(home, { recursive: true, force: true });
    await rm(otherHome, { recursive: true, force: true });
  }
});

test("BL-1003 document import availability requires an actual callable reader and grant, aligns listing with import errors across revocations and Homes", async t => {
  installHostUiText();
  const homeA = await mkdtemp(join(tmpdir(), "molis-bl1003-home-a-"));
  const homeB = await mkdtemp(join(tmpdir(), "molis-bl1003-home-b-"));
  const beforeEnv = process.env.MOLIS_WORK_HOME;
  let hostA: MolisWorkLocalHost | undefined;
  let hostB: MolisWorkLocalHost | undefined;
  t.after(async () => {
    if (beforeEnv === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = beforeEnv;
    await hostA?.close();
    await hostB?.close();
    await rm(homeA, { recursive: true, force: true });
    await rm(homeB, { recursive: true, force: true });
  });

  oauthNetwork(t, url => {
    if (String(url).endsWith("/markdown")) {
      return Response.json({ object: "page_markdown", markdown: "Built-in Notion body", truncated: false, unknown_block_ids: [] });
    }
    return Response.json({ object: "page", properties: {} });
  });

  const setupHome = async (home: string, label: string) => {
    await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const project = await catalog.createProject({ display_name: label, actor_id: "fixture-user" });
    catalog.close();
    const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    const client = typedActionClient(host.actionClient(ref));
    const caller = {
      actor_id: "fixture-user",
      project_id: project.project_id,
      audience: "user" as const,
      principal: { kind: "human" as const, entry: "workbench" as const },
      permissions: ["artifacts:read", "artifacts:write", "connectors:document:read", "connections:use"],
    };
    return { host, project, client, caller };
  };

  const a = await setupHome(homeA, "Home A");
  const b = await setupHome(homeB, "Home B");
  hostA = a.host;
  hostB = b.host;

  // Point ambient MOLIS_WORK_HOME at homeB while exercising homeA to verify strict per-Home isolation.
  process.env.MOLIS_WORK_HOME = homeB;

  // 1. Built-in Notion source in Home A: connected, available, and imports cleanly.
  await startService(homeA, "notion", a.project.project_id);
  const notionConn = withConnectorConnections(homeA, store =>
    store.createToken({ serviceId: "notion", displayName: "Notion A", token: "fixture-notion-a" }).connection_id,
  );
  const aInitial = await a.client.invoke(a.caller, artifactsActions.importSources, {});
  assert.equal(aInitial.sources.notion, true);
  assert.equal(aInitial.offered.find(row => row.source === "notion")?.problem, undefined);
  assert.ok(aInitial.connections.some(row => row.connection_id === notionConn));
  const notionImported = await a.client.invoke(a.caller, artifactsActions.importExternal, {
    source: "notion", url: "https://notion.so/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", connection_id: notionConn,
  });
  assert.equal(notionImported.text_available, true);

  // Helper to build a third-party document_import manifest.
  const thirdPartyManifest = (pluginUuid: string, id: string, serviceId: string, name: string, origins: string[] | null = ["https://acme.example.test"]) => ({
    plugin_uuid: pluginUuid,
    name,
    publisher: { publisher_id: "io.example.docs" },
    entrypoints: [{ deployment: "local" as const, entrypoint: "./plugin.mjs" }],
    permissions: [{ permission: "connections:use", reason: "读取外部文档" }],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    runtime: { scope: "home" as const },
    connection_services: [{
      service_id: serviceId,
      title: name,
      group_id: "work" as const,
      summary: "Third-party document source",
      ...(origins ? { origins } : {}),
      auth_kind: "token" as const,
      auth: { methods: [{ kind: "token" as const, label: `${name} token` }] },
      capabilities: [{ label: "文档导入", fulfillment: "live" as const }],
    }],
    integrations: [{
      integration_id: id,
      kind: "document_import" as const,
      service_id: serviceId,
      document_source: id,
      connection_methods: ["token" as const],
    }],
  });

  const registryA = await homeIntegrationRegistry(homeA);
  const registryB = await homeIntegrationRegistry(homeB);

  // 2. Third-party source with connected account BUT missing read implementation (null contribution + empty documents map).
  const missingManifest = thirdPartyManifest("12b38aa1-740d-4293-8135-00b89212a001", "missing-reader", "missing-reader-svc", "Missing Reader Docs");
  const emptyDocsManifest = thirdPartyManifest("12b38aa1-740d-4293-8135-00b89212a002", "empty-docs", "empty-docs-svc", "Empty Docs Map");
  registryA.attach(serviceInstance(missingManifest, "missing-install", {
    partitionId: a.project.project_id,
    contribution: () => null,
    granted: permission => permission === "connections:use",
  }));
  registryA.attach(serviceInstance(emptyDocsManifest, "empty-docs-install", {
    partitionId: a.project.project_id,
    contribution: () => ({ documents: {} }),
    granted: permission => permission === "connections:use",
  }));
  const missingConn = withConnectorConnections(homeA, store =>
    store.createToken({ serviceId: "missing-reader-svc", displayName: "Missing Acct", token: "fixture-missing" }).connection_id,
  );
  const emptyDocsConn = withConnectorConnections(homeA, store =>
    store.createToken({ serviceId: "empty-docs-svc", displayName: "Empty Acct", token: "fixture-empty" }).connection_id,
  );

  const withBrokenThirdParty = await a.client.invoke(a.caller, artifactsActions.importSources, {});
  const withBrokenEn = await a.client.invoke({ ...a.caller, locale: "en" }, artifactsActions.importSources, {});
  const withBrokenJa = await a.client.invoke({ ...a.caller, locale: "ja" }, artifactsActions.importSources, {});
  const enText = pageText("en");
  const jaText = pageText("ja");
  for (const [source, connId] of [["missing-reader", missingConn], ["empty-docs", emptyDocsConn]] as const) {
    assert.equal(withBrokenThirdParty.sources[source], false, `${source} must be unavailable without a callable reader`);
    const offer = withBrokenThirdParty.offered.find(row => row.source === source);
    assert.equal(offer?.problem?.code, "artifacts.document.driver_unavailable");
    assert.equal(offer?.problem?.text_key, "common.error.unavailable");
    assert.ok(offer?.problem?.reason && offer.problem.reason.length > 0);
    const offerEn = withBrokenEn.offered.find(row => row.source === source);
    assert.equal(offerEn?.problem?.text_key, "common.error.unavailable");
    assert.equal(offerEn?.problem?.reason, enText("common.error.unavailable"));
    assert.doesNotMatch(offerEn?.problem?.reason ?? "", /[\u4e00-\u9fff]/u);
    const offerJa = withBrokenJa.offered.find(row => row.source === source);
    assert.equal(offerJa?.problem?.text_key, "common.error.unavailable");
    assert.equal(offerJa?.problem?.reason, jaText("common.error.unavailable"));
    assert.equal(withBrokenThirdParty.connections.some(row => row.connection_id === connId), false, `${source} connections must not be offered when reader is missing`);

    await assert.rejects(
      a.client.invoke(a.caller, artifactsActions.importExternal, { source, url: `https://docs.example.test/${source}`, connection_id: connId }),
      (error: unknown) => {
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, "artifacts.document.driver_unavailable");
        assert.equal(actionHttpStatus(error), 503);
        return true;
      },
    );
  }

  // 3. Third-party source with working reader, then grant revoked, then connection revoked, then detached.
  const revocableManifest = thirdPartyManifest("12b38aa1-740d-4293-8135-00b89212a003", "acme-docs", "acme-docs-svc", "Acme Docs");
  let acmeGranted = true;
  let acmeReads = 0;
  const acmeContribution = {
    documents: {
      "acme-docs": {
        async read({ url }: { url: string }) {
          acmeReads += 1;
          return { source_id: "acme-home-a", source_url: url, title: "Acme Home A Doc", content: "Content from Home A", format: "markdown" as const, warnings: [] };
        },
      },
    },
  };
  const acmeInstanceA = serviceInstance(revocableManifest, "acme-install-a", {
    partitionId: a.project.project_id,
    contribution: () => acmeContribution,
    granted: permission => permission === "connections:use" && acmeGranted,
  });

  // Also verify BL-694 sandbox declaration: a reader whose service omits origins/tenant cannot be listed as available or import.
  const noOriginsManifest = thirdPartyManifest("12b38aa1-740d-4293-8135-00b89212a004", "no-origins", "no-origins-svc", "No Origins Docs", null);
  const noOriginsContribution = {
    documents: {
      "no-origins": {
        async read({ url }: { url: string }) {
          return { source_id: "no-origin-1", source_url: url, title: "Never", content: "Never", format: "markdown" as const, warnings: [] };
        },
      },
    },
  };
  registryA.attach(serviceInstance(noOriginsManifest, "no-origins-install", {
    partitionId: a.project.project_id,
    contribution: () => noOriginsContribution,
    granted: permission => permission === "connections:use",
  }));
  const noOriginsConn = withConnectorConnections(homeA, store =>
    store.createToken({ serviceId: "no-origins-svc", displayName: "No Origins Acct", token: "fixture-no-origins" }).connection_id,
  );
  const noOriginsStatus = await a.client.invoke(a.caller, artifactsActions.importSources, {});
  assert.equal(noOriginsStatus.sources["no-origins"], false);
  assert.equal(noOriginsStatus.offered.find(row => row.source === "no-origins")?.problem?.code, "artifacts.document.driver_unavailable");
  await assert.rejects(
    a.client.invoke(a.caller, artifactsActions.importExternal, { source: "no-origins", url: "https://acme.example.test/no-origins", connection_id: noOriginsConn }),
    (error: unknown) => error instanceof ActionError && error.code === "connector.plugin_requests.service_unknown",
  );
  registryA.attach(acmeInstanceA);
  const acmeConnA = withConnectorConnections(homeA, store =>
    store.createToken({ serviceId: "acme-docs-svc", displayName: "Acme A", token: "fixture-acme-a" }).connection_id,
  );

  // Healthy state: available and imports cleanly.
  const acmeReady = await a.client.invoke(a.caller, artifactsActions.importSources, {});
  assert.equal(acmeReady.sources["acme-docs"], true);
  assert.equal(acmeReady.offered.find(row => row.source === "acme-docs")?.problem, undefined);
  const acmeImported = await a.client.invoke(a.caller, artifactsActions.importExternal, {
    source: "acme-docs", url: "https://acme.example.test/spec-1", connection_id: acmeConnA,
  });
  assert.equal(acmeImported.title, "Acme Home A Doc");
  assert.equal(acmeReads, 1);

  // Revoke connections:use grant while account stays connected: listing reports plugin.grant_denied and import refuses before touching reader.
  acmeGranted = false;
  const acmeGrantRevoked = await a.client.invoke(a.caller, artifactsActions.importSources, {});
  assert.equal(acmeGrantRevoked.sources["acme-docs"], false);
  assert.equal(acmeGrantRevoked.offered.find(row => row.source === "acme-docs")?.problem?.code, "plugin.grant_denied");
  assert.equal(acmeGrantRevoked.offered.find(row => row.source === "acme-docs")?.problem?.text_key, "common.error.forbidden");
  const acmeGrantRevokedEn = await a.client.invoke({ ...a.caller, locale: "en" }, artifactsActions.importSources, {});
  assert.deepEqual(acmeGrantRevokedEn.offered.find(row => row.source === "acme-docs")?.problem, {
    code: "plugin.grant_denied",
    text_key: "common.error.forbidden",
    reason: enText("common.error.forbidden"),
  });
  const directOffersJa = await documentImportOffers(homeA, a.project.project_id, "ja");
  assert.deepEqual(directOffersJa.find(row => row.source === "acme-docs")?.problem, {
    code: "plugin.grant_denied",
    text_key: "common.error.forbidden",
    reason: jaText("common.error.forbidden"),
  });
  assert.equal(acmeGrantRevoked.connections.some(row => row.connection_id === acmeConnA), false);
  await assert.rejects(
    a.client.invoke(a.caller, artifactsActions.importExternal, { source: "acme-docs", url: "https://acme.example.test/spec-2", connection_id: acmeConnA }),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.grant_denied" && error.text_key === "common.error.forbidden",
  );
  assert.equal(acmeReads, 1, "revoked grant must block before invoking reader");

  // Restore grant, then disconnect the account: no driver problem, but source is unavailable and import refuses with credentials_unavailable.
  acmeGranted = true;
  withConnectorConnections(homeA, store => { store.disconnect(acmeConnA); });
  const acmeDisconnected = await a.client.invoke(a.caller, artifactsActions.importSources, {});
  assert.equal(acmeDisconnected.sources["acme-docs"], false);
  assert.equal(acmeDisconnected.offered.find(row => row.source === "acme-docs")?.problem, undefined);
  assert.equal(acmeDisconnected.connections.some(row => row.connection_id === acmeConnA && row.state === "connected"), false);
  await assert.rejects(
    a.client.invoke(a.caller, artifactsActions.importExternal, { source: "acme-docs", url: "https://acme.example.test/spec-3", connection_id: acmeConnA }),
    (error: unknown) => error instanceof ActionError && error.code === "artifacts.document.credentials_unavailable",
  );

  // Reconnect account, verify ready, then detach plugin: disappears from listing and import refuses with source_invalid.
  const acmeConnA2 = withConnectorConnections(homeA, store =>
    store.createToken({ serviceId: "acme-docs-svc", displayName: "Acme A2", token: "fixture-acme-reconnect" }).connection_id,
  );
  assert.equal((await a.client.invoke(a.caller, artifactsActions.importSources, {})).sources["acme-docs"], true);
  registryA.detach(revocableManifest.plugin_uuid, acmeInstanceA);
  const acmeDetached = await a.client.invoke(a.caller, artifactsActions.importSources, {});
  assert.equal(Object.hasOwn(acmeDetached.sources, "acme-docs"), false);
  await assert.rejects(
    a.client.invoke(a.caller, artifactsActions.importExternal, { source: "acme-docs", url: "https://acme.example.test/spec-4", connection_id: acmeConnA2 }),
    (error: unknown) => error instanceof ActionError && error.code === "artifacts.document.source_invalid",
  );

  // 4. Cross-Home isolation: Home B has the same source id ("acme-docs") connected WITHOUT a read implementation,
  // while Home A has a live working reader again. Each Home's listing and actual import stay strictly isolated.
  registryA.attach(acmeInstanceA);
  registryB.attach(serviceInstance(revocableManifest, "acme-install-b", {
    partitionId: b.project.project_id,
    contribution: () => null,
    granted: permission => permission === "connections:use",
  }));
  const acmeConnB = withConnectorConnections(homeB, store =>
    store.createToken({ serviceId: "acme-docs-svc", displayName: "Acme B", token: "fixture-acme-b" }).connection_id,
  );

  // Switch ambient MOLIS_WORK_HOME to homeA while checking homeB so ambient env never masks a cross-Home bug.
  process.env.MOLIS_WORK_HOME = homeA;
  const listB = await b.client.invoke(b.caller, artifactsActions.importSources, {});
  assert.equal(listB.sources["acme-docs"], false, "Home B must not inherit Home A's live reader");
  assert.equal(listB.offered.find(row => row.source === "acme-docs")?.problem?.code, "artifacts.document.driver_unavailable");
  assert.equal(listB.connections.some(row => row.connection_id === acmeConnA2 || row.connection_id === acmeConnB), false);
  await assert.rejects(
    b.client.invoke(b.caller, artifactsActions.importExternal, { source: "acme-docs", url: "https://acme.example.test/home-b", connection_id: acmeConnB }),
    (error: unknown) => error instanceof ActionError && error.code === "artifacts.document.driver_unavailable" && actionHttpStatus(error) === 503,
  );

  // Meanwhile Home A (with ambient env pointing back to homeB) still reads and saves strictly in Home A.
  process.env.MOLIS_WORK_HOME = homeB;
  const listA = await a.client.invoke(a.caller, artifactsActions.importSources, {});
  assert.equal(listA.sources["acme-docs"], true);
  assert.equal(listA.connections.some(row => row.connection_id === acmeConnB), false, "Home A must never list Home B's connection");
  const importedInA = await a.client.invoke(a.caller, artifactsActions.importExternal, {
    source: "acme-docs", url: "https://acme.example.test/home-a-isolated", connection_id: acmeConnA2,
  });
  assert.equal(importedInA.title, "Acme Home A Doc");
  assert.equal(acmeReads, 2);
});

test("HTML imports publish a complete document after the former parsing deadline", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-html-worker-"));
  const database = join(directory, "project.db");
  seedBoard(database);
  const store = new LocalProjectDatabase(database), library = openProjectVersionStores(store);
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = once(process, "worker");
  const pending = runWithMolisWorkHome(directory, () => importLocalArtifactDocument({ source: "file", filename: "long.html", content: "<title>Read me</title><article>Last paragraph</article>" },
    { projectId: DEMO_PROJECT_ID, actorId: LOCAL_PERSON_ACTOR_ID, ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "/projects/current", artifacts: library.artifacts }));
  await started;
  t.mock.timers.tick(60_000);
  const imported = await pending;
  const record = withBody(directory, library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, imported))!;
  assert.ok(record.payload && typeof record.payload === "object" && "content" in record.payload && typeof record.payload.content === "string");
  assert.match(record.payload.content, /Last paragraph/);
});

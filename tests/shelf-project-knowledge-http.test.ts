import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { IMPORTED_DOCUMENT_TYPE } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { openTestShelfStore } from "./shelf-direct-actions.js";
import { withBody } from "./fixtures/artifacts.js";
import { openTestHome } from "./fixtures/test-home.js";

// specs/project-knowledge §9: what Shelf saves into a project is an imported document there, saved through the 成果库's own import
// as the confirming person; the project's agents find and read it like any other piece (Coding's side: tests/coding-materials-http.test.ts).
// Shelf S3: the copy is the Home instance's, the save-as-material pair the project instance's, both under the plugin's own routes.
test("Shelf saves the confirmed full text into project knowledge, a new version when it changed, per project, and refuses what is not text", async t => {
  const home = mkdtempSync(join(tmpdir(), "shelf-knowledge-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "测试项目", actor_id: "web-user" });
  const otherProject = await catalog.createProject({ display_name: "另一个项目", actor_id: "web-user" });
  for (const each of [project, otherProject]) assert.throws(() => catalog.addProjectPlugin({ project_id: each.project_id, plugin_id: "artifacts", actor_id: "web-user" }), (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found");
  catalog.close();
  const store = new LocalProjectDatabase(project.database_path);
  const token = "shelf-knowledge-test-control-0123456789abcdef";
  let server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token });
  const listen = async () => {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address !== "string");
    return `http://127.0.0.1:${address.port}`;
  };
  let origin = await listen();
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); rmSync(home, { recursive: true, force: true }); });
  const request = async (path: string, body?: unknown) => {
    const response = await fetch(origin + path, { method: body === undefined ? "GET" : "POST",
      ...(body === undefined ? {} : { headers: { origin, "content-type": "application/json", "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const shelf = "/api/platform/shelf", at = (each: { project_id: string }) => `/projects/${encodeURIComponent(each.project_id)}${shelf}`;
  const documents = () => openProjectVersionStores(store).artifacts.query;

  const original = "﻿旧版🌲\r\n" + "完整原文。".repeat(4_500) + "\n末尾不能被预览截断";
  const admitted = await request(shelf + "/items", { filename: "notes.md", bytes_base64: Buffer.from(original).toString("base64") });
  assert.equal(admitted.status, 200, JSON.stringify(admitted.body));
  const id = admitted.body.item.item_id, material = `/items/${id}/project-material`, path = at(project) + material;
  const preview = await request(path);
  assert.equal(preview.status, 200, JSON.stringify(preview.body)); assert.equal(preview.body.payload.text, original);
  assert.equal(preview.body.project_title, "测试项目"); assert.ok(!JSON.stringify(preview.body).includes(home));
  assert.equal((await request(shelf + material)).status, 400, "outside a project there is no project to save into");

  // What is saved is the confirmed text, not words the request sends along; the same text again keeps its version.
  const save = await request(path, { expected_fingerprint: preview.body.fingerprint, text: "伪造正文" });
  assert.equal(save.status, 200, JSON.stringify(save.body)); assert.equal(save.body.version, 1);
  const first = documents().getArtifactVersion(project.project_id, save.body.reference)!;
  assert.equal(first.artifact_type_id, IMPORTED_DOCUMENT_TYPE);
  assert.deepEqual(save.body.reference, { version_uuid: first.version_uuid });
  // The 成果库 keeps the saved document's body itself (batch 111-3b).
  const firstBody = withBody(home, first).payload;
  assert.ok(JSON.stringify(firstBody).includes("末尾不能被预览截断") && !JSON.stringify(firstBody).includes("伪造正文"));
  assert.deepEqual((await request(path, { expected_fingerprint: preview.body.fingerprint })).body.reference, save.body.reference);

  // Another project gets its own document.
  const other = await request(at(otherProject) + material, { expected_fingerprint: preview.body.fingerprint });
  assert.equal(other.status, 200, JSON.stringify(other.body)); assert.notEqual(other.body.reference.version_uuid, save.body.reference.version_uuid);
  const otherStore = new LocalProjectDatabase(otherProject.database_path);
  try {
    const otherDocuments = openProjectVersionStores(otherStore).artifacts.query;
    assert.notEqual(otherDocuments.getArtifactVersion(otherProject.project_id, other.body.reference)!.artifact_id, first.artifact_id);
    assert.equal(otherDocuments.getArtifactVersion(otherProject.project_id, save.body.reference), null);
    assert.equal(documents().getArtifactVersion(project.project_id, other.body.reference), null);
  } finally { otherStore.close(); }

  // An edit after the preview is a conflict; confirmed again, it is the next version of the same document, the first kept as it was.
  const changed = "新版🙂\r\n" + "  详细正文。\n".repeat(31_000) + "现在只允许核对文档，不做修改。";
  assert.ok(Buffer.byteLength(changed) > 512 * 1024);
  assert.equal((await request(`${shelf}/items/${id}/edit`, { text: changed, expected_content_hash: (await fetch(`${origin}${shelf}/items/${id}/file`)).headers.get("etag")?.replaceAll('"', "") })).status, 200);
  assert.equal((await request(path, { expected_fingerprint: preview.body.fingerprint })).status, 409);
  const second = await request(path); assert.notEqual(second.body.fingerprint, preview.body.fingerprint);
  const saved2 = await request(path, { expected_fingerprint: second.body.fingerprint });
  assert.deepEqual([saved2.status, saved2.body.version], [200, 2]);
  assert.notEqual(saved2.body.reference.version_uuid, first.version_uuid);
  const afterEdit = withBody(home, documents().getArtifactVersion(project.project_id, saved2.body.reference))!.payload as { content: string };
  assert.ok(afterEdit.content === changed, "the entire edit makes it to project knowledge");
  await new Promise<void>(resolve => server.close(() => resolve()));
  server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token }); origin = await listen();
  assert.deepEqual(documents().getArtifactVersion(project.project_id, save.body.reference), first, "the first version survives the restart unchanged");

  // A hidden copy, binary, NUL and the sample are not saved.
  await request(`${shelf}/items/${id}/hide`, {});
  assert.equal((await request(path)).status, 400);
  for (const [filename, bytes] of [["binary.txt", Buffer.from([0xff, 0xfe, 1])], ["null.txt", Buffer.from("a\0b")]] as const) {
    const item = (await request(shelf + "/items", { filename, bytes_base64: bytes.toString("base64") })).body.item;
    assert.equal((await request(`${at(project)}/items/${item.item_id}/project-material`)).status, 400, filename);
  }
  const sample = await openTestShelfStore(home).seedSample();
  assert.equal((await request(`${at(project)}/items/${sample.item_id}/project-material`)).status, 400);
  assert.deepEqual([...new Set(documents().listArtifacts(project.project_id, { artifact_type_id: IMPORTED_DOCUMENT_TYPE }).map(row => row.artifact_id))], [first.artifact_id]);
});

// Decision 97: the reason is the Shelf's own words, so it has to leave through the plugin refusal door as the Shelf said it.
test("Shelf says in the reader's language why a material cannot be saved to the project", async t => {
  const home = await openTestHome(t);
  const { project_id } = await home.createProject("置物架说明");
  const shelf = `/projects/${encodeURIComponent(project_id)}/api/platform/shelf`;
  const post = (path: string, body: unknown) => fetch(home.origin + shelf + path, { method: "POST", body: JSON.stringify(body), headers: {
    origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
  const admit = async (body: Record<string, unknown>) => {
    const response = await post("/items", body), admitted = await response.json();
    assert.equal(response.status, 200, JSON.stringify(admitted));
    return admitted.item.item_id as string;
  };
  const bytes_base64 = Buffer.from("stand-in bytes").toString("base64");
  const extractFirst = { zh: "请先在置物架提取文字，再保存到项目资料。", en: "Extract the text in Shelf before saving it to the project.",
    ja: "Shelf でテキストを抽出してから、プロジェクトの資料に保存してください。" };
  const cases = [
    { item: await admit({ filename: "报告.pdf", mime: "application/pdf", bytes_base64 }), status: 400, code: "shelf.not_text", text_key: "shelf.error.extract-first", words: extractFirst },
    { item: await admit({ filename: "密钥.txt", bytes_base64, sensitive: true }), status: 403, code: "shelf.forbidden", text_key: "shelf.error.sensitive-save",
      words: { zh: "敏感材料不能保存到项目资料。", en: "Sensitive materials can’t be saved to a project.", ja: "機密性の高い資料はプロジェクトに保存できません。" } },
    { item: await admit({ filename: "录像.mov", reference_only: true, size_bytes: 64 * 1024 * 1024 }), status: 400, code: "shelf.missing_output", text_key: "shelf.error.reference-only",
      words: { zh: "只保存了本机原件的位置，置物架上没有可读取的副本。", en: "Only the location of the original on this device was saved. There’s no copy in Shelf to read.",
        ja: "この端末にある元のファイルの場所だけが保存されています。Shelf には読み込めるコピーがありません。" } },
  ];
  for (const { item, status, code, text_key, words } of cases) for (const [locale, error] of Object.entries(words)) {
    const response = await fetch(`${home.origin}${shelf}/items/${item}/project-material`, { headers: { cookie: `molis_work_locale=${locale}` } });
    const body = await response.json();
    assert.deepEqual([response.status, body.code, body.text_key, body.error], [status, code, text_key, error], `${text_key} in ${locale}`);
  }
  // The route's own refusal, before any action runs, keeps its words the same way.
  const empty = await post("/folders", { name: "空文件夹", entries: [] }), refused = await empty.json();
  assert.deepEqual([empty.status, refused.code, refused.text_key], [400, "shelf.invalid", "shelf.error.folder-required"]);
});

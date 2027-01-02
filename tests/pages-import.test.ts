import { pagesTestPorts } from "./fixtures/pages-actions.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pagesBodyContent, type PagesBody, type PagesRecord } from "@molis-ai/molis-work-plugin-pages/contract";
import {
  pagesActions,
  type PagesStore,
  type PreparedPagesImport,
} from "@molis-ai/molis-work-plugin-pages";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { servePages } from "./fixtures/pages-runtime.js";

const PROJECT = "pages-import-project";
const OTHER = "pages-import-other";
const FILES = [
  { name: "导入甲.md", data: Buffer.from("# 导入甲\n\n正文甲。", "utf8").toString("base64") },
  { name: "导入乙.md", data: Buffer.from("# 导入乙\n\n正文乙。", "utf8").toString("base64") },
];
const bodyOf = (text: string): PagesBody => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "pages-import-"));
  try { await run(home); }
  finally { await rm(home, { recursive: true, force: true }); }
}

/** The preview and the import are the two actions the page's import routes run; a body the schema refuses is refused here. */
async function post(store: PagesStore, pathname: string, body: Record<string, unknown>, project = PROJECT) {
  const { actions } = pagesTestPorts(store, project);
  const result = pathname.endsWith("/preview") ? await actions.invoke(pagesActions.previewImport, body as never)
    : await actions.invoke(pagesActions.import, body as never);
  return { status: 200, body: result };
}

async function preview(store: PagesStore, files = FILES): Promise<PreparedPagesImport> {
  const response = await post(store, "/api/pages/import/preview", { files });
  assert.equal(response?.status, 200);
  return response.body as PreparedPagesImport;
}

test("Pages 导入预览只转换，选择的文档才落库并可重开编辑", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    const folder = store.createFolder({ title: "导入文件夹" });
    const prepared = await preview(store);
    assert.equal(prepared.documents.length, 2);
    assert.equal(store.list().length, 0);
    const chosen = prepared.documents[1];
    // Block ids are given when the document is stored (roadmap item 75); the content is the preview's.
    const expectedBody = pagesBodyContent(JSON.parse(JSON.stringify(chosen.body)));
    assert.equal(store.list().length, 0);
    // A body the client writes beside the files is dropped (W1-b): the document is read from the file, never from the request.
    const result = await post(store, "/api/pages/import", {
      files: FILES, selected_keys: [chosen.key], request_id: randomUUID(), folder_id: folder.id,
      body: bodyOf("客户端伪造正文不应落库"),
    });
    assert.equal(result?.status, 200);
    const documents = (result.body as { documents: PagesRecord[] }).documents;
    assert.equal(documents.length, 1);
    assert.equal(documents[0].title, chosen.title);
    assert.equal(documents[0].folder_id, folder.id);
    assert.deepEqual(pagesBodyContent(documents[0].body), expectedBody);
    const other = openPagesStore(home, OTHER);
    try { assert.equal(other.list().length, 0, "the other project's library holds none of it"); } finally { other.close(); }
    const id = documents[0].id;
    store.close();
    const reopened = openPagesStore(home, PROJECT);
    assert.deepEqual(pagesBodyContent(reopened.get(id).body), expectedBody);
    reopened.update(id, { body: bodyOf("用户继续编辑") });
    assert.match(JSON.stringify(reopened.get(id).body), /用户继续编辑/u);
    reopened.close();
  });
});

test("Pages 导入拒绝无选择、重复选择、未知 key、坏请求标识，且不写入", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    try {
      const prepared = await preview(store);
      const key = prepared.documents[0].key;
      for (const [selected_keys, code] of [[undefined, "actions.input_invalid"], [[], "actions.input_invalid"], [[key, key], "actions.input_invalid"], [["unknown-document"], "pages.invalid"], [[12], "actions.input_invalid"]] as const) {
        await assert.rejects(() => post(store, "/api/pages/import", { files: FILES, selected_keys, request_id: randomUUID() }), { code });
      }
      for (const request_id of [undefined, "", "not-a-uuid"]) {
        await assert.rejects(() => post(store, "/api/pages/import", { files: FILES, selected_keys: [key], request_id }), { code: "actions.input_invalid" });
      }
      assert.equal(store.list().length, 0);
    } finally { store.close(); }
  });
});

test("Pages 导入的文件夹隔离：别的项目的文件夹被拒绝，且不写入", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    try {
      const prepared = await preview(store);
      const elsewhere = openPagesStore(home, OTHER);
      const foreignFolder = elsewhere.createFolder({ title: "其他项目" });
      await assert.rejects(() => post(store, "/api/pages/import", {
        files: FILES, selected_keys: [prepared.documents[0].key], request_id: randomUUID(), folder_id: foreignFolder.id,
      }), { code: "pages.not_found", text_key: "pages.error.folder-not-found" });
      assert.equal(store.list().length, 0);
      assert.equal(elsewhere.list().length, 0);
      elsewhere.close();
    } finally { store.close(); }
  });
});

test("W5-01-PAGES-02 a project_id in the query or the body that is not this project's is refused on the import routes, and nothing is written", async (t) => {
  const pages = await servePages(t);
  const refused = async (suffix: string, body: Record<string, unknown>, query = "") => {
    const response = await pages.request(suffix + query, body);
    assert.notEqual(response.status, 200, `${suffix}${query}`);
    assert.equal((await response.json() as { code: string }).code, "actions.scope_mismatch");
  };
  for (const suffix of ["/import/preview", "/import"]) {
    await refused(suffix, { files: FILES, selected_keys: ["x"], request_id: randomUUID(), project_id: OTHER });
    await refused(suffix, { files: FILES, selected_keys: ["x"], request_id: randomUUID() }, `?project_id=${OTHER}`);
  }
  const store = openPagesStore(pages.home, pages.project.project_id), other = openPagesStore(pages.home, OTHER);
  try { assert.equal(store.list().length + other.list().length, 0); } finally { store.close(); other.close(); }
  // The project it is mounted in is accepted, and the page's own id is stripped before the action sees it.
  const prepared = await pages.http<PreparedPagesImport>("/import/preview", { files: FILES, project_id: pages.project.project_id });
  assert.equal(prepared.documents.length, 2);
});

test("Pages 整批创建失败会回滚，失败请求可用相同标识重试", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    try {
      const existing = store.create({ title: "原有文档", body: bodyOf("不应改动") });
      const batch = {
        request_id: randomUUID(), request_hash: "a".repeat(64),
        documents: [{ title: "第一篇", body: bodyOf("第一篇") }, { title: "第二篇", body: { type: "paragraph" } as never }],
      };
      assert.throws(() => store.importDocuments(batch), { code: "pages.invalid", kind: "invalid", text_key: "common.error.invalid" });
      assert.deepEqual(store.list(), [existing]);
      const retried = store.importDocuments({ ...batch, documents: [{ title: "第一篇", body: bodyOf("第一篇") }] });
      assert.equal(retried.length, 1);
      assert.equal(store.list().length, 2);
    } finally { store.close(); }
  });
});

test("Pages 一批文件中有坏文件时，预览与导入都不写入", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    try {
      const prepared = await preview(store);
      const files = [FILES[0], { name: "坏文件.md", data: "not base64!" }];
      for (const pathname of ["/api/pages/import/preview", "/api/pages/import"]) {
        await assert.rejects(() => post(store, pathname, {
          files, selected_keys: [prepared.documents[0].key], request_id: randomUUID(),
        }), { code: "pages.invalid" });
        assert.equal(store.list().length, 0);
      }
    } finally { store.close(); }
  });
});

test("Pages 导入重试返回相同 ID 与最新编辑，重开后仍幂等", async () => {
  await withHome(async (home) => {
    let store = openPagesStore(home, PROJECT);
    try {
      const prepared = await preview(store);
      const input = { files: FILES, selected_keys: prepared.documents.map((document) => document.key), request_id: randomUUID() };
      const first = await post(store, "/api/pages/import", input);
      const original = (first?.body as { documents: PagesRecord[] }).documents;
      const edited = store.update(original[0].id, { title: "导入后已改标题", body: bodyOf("导入后编辑") });
      store.close();
      store = openPagesStore(home, PROJECT);
      const second = await post(store, "/api/pages/import", { ...input, files: FILES.map(({ name, data }) => ({ data, name })), selected_keys: [...input.selected_keys].reverse() });
      const retried = (second?.body as { documents: PagesRecord[] }).documents;
      assert.deepEqual(retried.map((document) => document.id), original.map((document) => document.id));
      assert.deepEqual(retried[0], edited);
      assert.equal(store.list().length, 2);
      const elsewhere = openPagesStore(home, OTHER);
      try {
        const other = await post(elsewhere, "/api/pages/import", input, OTHER);
        assert.notEqual((other?.body as { documents: PagesRecord[] }).documents[0].id, original[0].id);
        assert.equal(elsewhere.list().length, 2);
      } finally { elsewhere.close(); }
      assert.equal(store.list().length, 2);
    } finally { store.close(); }
  });
});

test("Pages 同一导入标识更改文件、选择或文件夹都会冲突，不写入新文档", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    try {
      const prepared = await preview(store);
      const input = { files: FILES, selected_keys: prepared.documents.map((document) => document.key), request_id: randomUUID() };
      await post(store, "/api/pages/import", input);
      const before = store.list();
      const folder = store.createFolder({ title: "其他文件夹" });
      const alternatives = [
        { ...input, files: [{ ...FILES[0], data: Buffer.from("改变的正文").toString("base64") }, FILES[1]] },
        { ...input, selected_keys: [input.selected_keys[0]] },
        { ...input, folder_id: folder.id },
      ];
      for (const alternate of alternatives) {
        await assert.rejects(() => post(store, "/api/pages/import", alternate), (error: unknown) => {
          const { status, body } = actionErrorResponse(error);
          assert.deepEqual([status, body.code, body.text_key], [409, "pages.unavailable", "pages.error.import-changed"]);
          return true;
        });
        assert.deepEqual(store.list(), before);
      }
    } finally { store.close(); }
  });
});

test("Pages 导入已删除文档的旧请求不会把文档重新创建", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    try {
      const prepared = await preview(store);
      const input = { files: FILES, selected_keys: prepared.documents.map((document) => document.key), request_id: randomUUID() };
      const first = await post(store, "/api/pages/import", input);
      const documents = (first?.body as { documents: PagesRecord[] }).documents;
      store.delete(documents[0].id);
      await assert.rejects(() => post(store, "/api/pages/import", input), (error: unknown) => {
        const result = actionErrorResponse(error);
        assert.equal(result.status, 409, "已完成的导入不能被当作初次输入错误而重新创建");
        assert.deepEqual([result.body.code, result.body.text_key], ["pages.unavailable", "pages.error.import-removed"]);
        return true;
      });
      assert.deepEqual(store.list(), [documents[1]]);
    } finally { store.close(); }
  });
});

test("W5-01-PAGES-03 Pages on the Runtime: import and document writes accept large bodies, other routes keep the 1 MB envelope", async (t) => {
  const pages = await servePages(t);
  const padding = " ".repeat(1_050_000);
  const largeFiles = [{ name: "large.txt", data: Buffer.from("正文" + " ".repeat(790_000)).toString("base64") }];
  const prepared = await pages.http<PreparedPagesImport>("/import/preview", { files: largeFiles });
  const imported = await pages.http<{ documents: PagesRecord[] }>("/import", {
    files: largeFiles, selected_keys: [prepared.documents[0].key], request_id: randomUUID(),
  });
  assert.equal(imported.documents.length, 1);
  const largeText = "界".repeat(355_000);
  const created = await pages.http<{ document: PagesRecord }>("", { title: "长文", body: bodyOf(largeText + "初稿") });
  assert.deepEqual(pagesBodyContent(created.document.body), bodyOf(largeText + "初稿"));
  const documentPath = "/" + created.document.id;
  await pages.http(documentPath, { body: bodyOf(largeText + "改稿") });
  for (const suffix of ["/folders", documentPath + "/comments"]) {
    const ordinary = await pages.request(suffix, { title: "应拒绝", padding });
    // W3-02-D: a body that is too large is 413 (kind too_large), no longer the generic 400; the Pages import client clears the submission on it.
    assert.equal(ordinary.status, 413);
    const refused = await ordinary.json() as { code: string; details: unknown };
    assert.deepEqual([refused.code, refused.details], ["actions.input_too_large", { max_bytes: 1_000_000 }]);
  }
  for (const suffix of ["", documentPath, "/import/preview", "/import"]) {
    const tooLarge = await pages.request(suffix, { files: FILES, padding: " ".repeat(15_000_000) });
    assert.equal(tooLarge.status, 413);
    const refused = await tooLarge.json() as { code: string; details: unknown };
    assert.deepEqual([refused.code, refused.details], ["actions.input_too_large", { max_bytes: 15_000_000 }]);
  }
  const persisted = openPagesStore(pages.home, pages.project.project_id);
  try {
    assert.equal(persisted.list().length, 2);
    assert.equal(persisted.get(imported.documents[0].id).title, prepared.documents[0].title);
    assert.deepEqual(pagesBodyContent(persisted.get(created.document.id).body), bodyOf(largeText + "改稿"));
  } finally { persisted.close(); }
});

test("P1-10: pages store importDocuments imports all 1001 selected documents in one request", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    try {
      const documents = Array.from({ length: 1001 }, (_, index) => ({
        title: `批量文档 ${index + 1}`,
        body: bodyOf(`正文 ${index + 1}`),
      }));
      const imported = store.importDocuments({
        request_id: randomUUID(),
        request_hash: "a".repeat(64),
        documents,
      });
      assert.equal(imported.length, 1001);
      assert.equal(store.list().length, 1001);
    } finally { store.close(); }
  });
});

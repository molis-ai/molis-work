import assert from "node:assert/strict";
import test from "node:test";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { directoryList, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

const rows = (...ids: string[]) => ids.map(id => ({ id, title: id }));

test("a directory keeps the plugin's order, stops where its room ends and says how many rows are left", () => {
  assert.deepEqual(directoryList([{ rows: rows("a", "b") }, { title: "Folder", rows: rows("c", "d") }, { title: "Last", rows: rows("e") }], 3),
    { sections: [{ rows: rows("a", "b") }, { title: "Folder", rows: rows("c") }], more: 2 });
  assert.deepEqual(directoryList([{ title: "Empty", rows: [] }], 10), { sections: [], more: 0 }, "a section without rows leaves no heading");
});

test("a directory is the person's own read with the platform's types and schemas", () => {
  const list = defineDirectoryListAction("notes.directory.list", ["notes:read"]);
  assert.deepEqual(inspectActionDeclarations([list], undefined), []);
  for (const action of [{ ...list.action, effect: "local_write" as const }, { ...list.action, audiences: ["agent" as const] }, { ...list.action, output_schema: { type: "object" } }]) {
    assert.ok(inspectActionDeclarations([{ ...list, action }], undefined).some(problem => problem.includes("目录协议 v1")), JSON.stringify(Object.keys(action)));
  }
});

test("the workbench asks only the plugins in front, draws folders as sections and gives nothing for a plugin without a directory", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t), pages = builtinPluginUuid("pages"), diff = builtinPluginUuid("diff");
  const project = await home.project("Directory", [pages]);
  const at = `/projects/${project.project_id}`, post = async <T>(path: string, body: unknown): Promise<T> => {
    const reply = await home.request(at + path, { method: "POST", body });
    assert.ok(reply.ok, `${path} ${reply.status} ${await reply.clone().text()}`);
    return await reply.json() as T;
  };
  const make = (title: string, folder_id?: string) => post<{ document: { id: string } }>(`/api/plugins/${pages}/pages`, { title, markdown: "x", ...(folder_id ? { folder_id } : {}) });
  await make("Loose");
  const { folder } = await post<{ folder: { id: string } }>(`/api/plugins/${pages}/pages/folders`, { title: "Venue" });
  await make("Gate", folder.id);
  const read = (plugins: string[], limit?: number) => post<{ groups: unknown[] }>("/api/directory/list", { plugins, ...(limit ? { limit } : {}) });
  const { groups } = await read([pages, diff]) as { groups: Array<{ plugin: string; sections: Array<{ title?: string; rows: Array<{ title: string; kind?: string }> }>; more: number }> };
  assert.equal(groups[0]!.sections[0]!.rows[0]!.kind, "pages_document", "a row names what it is, for what the platform does with an object");
  assert.deepEqual(groups.map(group => [group.plugin, group.more, group.sections.map(section => [section.title, section.rows.map(row => row.title)])]),
    [[pages, 0, [[undefined, ["Loose"]], ["Venue", ["Gate"]]]]]);
  assert.equal(((await read([pages], 1)).groups[0] as { more: number }).more, 1);
  assert.deepEqual((await read([])).groups, [], "nothing in front, nothing asked");
});

test("the platform's own pages answer under the ids the shell names them by", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t), project = await home.project("Platform pages");
  const at = `/projects/${project.project_id}`, post = async <T>(path: string, body: unknown): Promise<T> => {
    const reply = await home.request(at + path, { method: "POST", body });
    assert.ok(reply.ok, `${path} ${reply.status} ${await reply.clone().text()}`);
    return await reply.json() as T;
  };
  const { version_uuid } = await post<{ version_uuid: string }>("/api/artifacts/import", { source: "file", filename: "Brief.md", content: "kept" });
  const { groups } = await post<{ groups: Array<{ plugin: string; sections: Array<{ rows: Array<{ id: string; title: string }> }>; more: number }> }>(
    "/api/directory/list", { plugins: ["artifacts", "sessions"] });
  // A row opens the version the way a search hit does; Sessions with no source connected lists nothing and says so by an empty group.
  assert.deepEqual(groups.map(group => [group.plugin, group.more, group.sections.flatMap(section => section.rows)]),
    [["artifacts", 0, [{ id: `/artifacts/versions/${version_uuid}`, title: "Brief" }]], ["sessions", 0, []]]);
});

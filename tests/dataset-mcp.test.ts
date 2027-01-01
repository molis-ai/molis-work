import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalActionGatewayClient, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, openProjectVersionStores, projectActionAvailability } from "@molis-ai/molis-work-app-local-host/testing";
import { createActionMcpPorts, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { parseCsv, DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { openDatasetStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { serveTestHost, type TestHostServer } from "./fixtures/test-home.js";

// One Home has one execution owner, the resident Host (Dataset runs on its Plugin Runtime, W5-01): each external tool is an MCP
// port whose calls cross the gateway to that Host, as the standard MCP launcher's do. This test builds both in one process;
// reopening means the Host object is closed and rebuilt, not an OS process or an external MCP child.
test("W5-01-DATASET-02: Dataset standard MCP preserves tables and publications across tool calls and a rebuilt Host object", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dataset-mcp-"));
  let host: MolisWorkLocalHost | undefined, web: TestHostServer | undefined;
  const start = async () => {
    let withCatalog!: Parameters<typeof projectActionAvailability>[0];
    host = new MolisWorkLocalHost({ homeDirectory: home, actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), home),
      completeText: async () => JSON.stringify({ name: "MCP 列名" }) });
    withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
    web = await serveTestHost(null, { home, host });
  };
  const stop = async () => { await web?.close(); await host?.close(); web = undefined; host = undefined; };
  t.after(async () => { await stop(); await rm(home, { recursive: true, force: true }); });
  await start();
  const a = await web!.createProject("MCP Dataset a", [DATASET_PLUGIN_ID]), b = await web!.createProject("MCP Dataset b", [DATASET_PLUGIN_ID]);

  // What each tool may do is what the person granted it: the writers every Dataset action, the reader the ones that only read.
  const datasetViews = async (clientId: string, projectId: string) => (await web!.inspect(clientId, projectId)).filter(view => view.capability_id.startsWith("dataset."));
  const readsOnly = (view: ActionView) => view.action.permissions.every(permission => permission === "dataset:read");
  await web!.grant("writer", a.project_id, await datasetViews("writer", a.project_id));
  const readerViews = await datasetViews("reader", a.project_id);
  await web!.grant("reader", a.project_id, readerViews.filter(readsOnly));
  await web!.revoke("reader", a.project_id, readerViews.filter(view => !readsOnly(view)));
  await web!.grant("other", b.project_id, await datasetViews("other", b.project_id));

  type Tool = ReturnType<typeof createActionMcpPorts>;
  const connect = (clientId: string, projectId: string): Tool => createActionMcpPorts({ serverInfo: { name: "external-dataset", version: "1" },
    service: new LocalActionGatewayClient({ url: web!.origin, homeDirectory: home, clientId, projectId, controlToken: web!.controlToken }),
    context: () => ({ actor_id: clientId, project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId }, permissions: [] }) });
  // W4-6-07 RAC-633-MIG-01 N26: the reset keeps every current tool at version 1.
  const tool = (name: string) => `dataset.${name}`;
  const answer = async (client: Tool, name: string, args: Record<string, unknown>) =>
    (await handleMcpMessage({ id: 1, method: "tools/call", params: { name: tool(name), arguments: args } }, client))!.result as { isError: boolean; content: Array<{ text: string }>; structuredContent?: unknown };
  const call = async (client: Tool, name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const result = await answer(client, name, args);
    assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent as any;
  };

  let writer = connect("writer", a.project_id), reader = connect("reader", a.project_id);
  const other = () => connect("other", b.project_id);
  const tools = await handleMcpMessage({ id: 1, method: "tools/list", params: {} }, writer);
  assert.deepEqual((tools!.result as { tools: Array<{ name: string }> }).tools.map(item => item.name).filter(name => name.startsWith("dataset.")).sort(),
    ["list", "get", "create", "update", "edit", "rows.list", "rows.append", "summary", "delete", "columns.add", "columns.ai", "import", "export", "versions", "snapshot", "rollback", "presentation.values", "artifacts.pin", "search.entries", "subject.read",
      // The shared workflow content station (other work hands CSV in, reads the table out).
      "content.list", "content.read", "content.receive", "content.create", "content.append", "content.summary"].map(name => tool(name)).sort());
  const restricted = await call(reader, "list");
  assert.equal(restricted.ai_available, false);
  assert.equal(restricted.ai_unavailable_reason, "actions.forbidden");
  let { dataset } = await call(writer, "create", { title: "外部数据表" });
  assert.equal((await call(reader, "get", { id: dataset.id })).dataset.title, dataset.title);
  assert.deepEqual((await call(other(), "list")).items, []);
  for (const [client, name, args] of [[other(), "get", { id: dataset.id }], [reader, "create", {}]] as const) {
    assert.equal((await answer(client, name, args)).isError, true);
  }
  // A project named in the arguments is dropped before the handler (W1-b): the table is made in the writer's own project, never in B.
  const scoped = (await call(writer, "create", { title: "本项目", project_id: "b" })).dataset;
  assert.ok((await call(reader, "list")).items.some((one: { id: string }) => one.id === scoped.id)); assert.deepEqual((await call(other(), "list")).items, []);
  const raw = "=Total,'=Total\n@team,'@team", guarded = "'=Total,''=Total\n'@team,''@team";
  const imported = (await call(writer, "import", { id: scoped.id, csv: raw })).dataset;
  assert.deepEqual(imported.columns.map((column: { name: string }) => column.name), ["=Total", "'=Total"]);
  assert.deepEqual(Object.values(imported.rows[0].cells), ["@team", "'@team"]);
  const check = { id: scoped.id, query: "absent", check_ids: [imported.rows[0].id] };
  const checked = await call(reader, "rows.list", check);
  assert.deepEqual([checked.items, checked.row_count, checked.outside], [[], 0, imported.rows]);
  assert.deepEqual((await call(reader, "rows.list", { ...check, id: dataset.id })).outside, []);
  assert.equal((await answer(other(), "rows.list", check)).isError, true);
  const download = (await call(reader, "export", { id: scoped.id })).csv;
  assert.equal(download, guarded);
  const restore = { id: scoped.id, csv: download, restore_export_quotes: true };
  assert.equal((await answer(reader, "import", restore)).isError, true);
  assert.equal((await call(reader, "get", { id: scoped.id })).dataset.version, imported.version);
  const restored = (await call(writer, "import", restore)).dataset;
  assert.deepEqual(restored.columns.map((column: { name: string }) => column.name), ["=Total", "'=Total"]);
  assert.deepEqual(restored.rows[0].cells, imported.rows[0].cells);
  await call(writer, "delete", { id: scoped.id });
  const csvImport = await call(writer, "import", { id: dataset.id, csv: '姓名,说明\r\n一骏,"first\r\nsecond, ""quote"""' });
  dataset = csvImport.dataset;
  const beforeImport = (await call(reader, "versions", { id: dataset.id })).items[0];
  assert.equal(beforeImport.id, csvImport.replaced_version_id);
  assert.deepEqual([beforeImport.snapshot.title, beforeImport.snapshot.columns], ["外部数据表", []]);
  const csv = (await call(reader, "export", { id: dataset.id })).csv;
  assert.deepEqual(parseCsv(csv).rows.map(row => row.cells), dataset.rows.map((row: { cells: Record<string, string> }) => row.cells));
  const original = dataset;
  const { version } = await call(writer, "snapshot", { id: dataset.id, note: "原始表" });
  dataset = (await call(writer, "columns.add", { id: dataset.id, prompt: "本地列" })).dataset;
  dataset = (await call(writer, "columns.ai", { id: dataset.id, prompt: "拟一个日期列名" })).dataset;
  assert.equal(dataset.columns.at(-1).name, "MCP 列名");
  // 决定 70: an update that read an earlier version is merged, not refused: the columns added since stay.
  dataset = (await call(writer, "update", { id: dataset.id, title: "读得早的改动", read_version: original.version })).dataset;
  assert.deepEqual([dataset.title, dataset.columns.at(-1).name], ["读得早的改动", "MCP 列名"]);
  const names = (table: { columns: Array<{ name: string }> }) => table.columns.map(column => column.name), changed = names(dataset), back = await call(writer, "rollback", { id: dataset.id, version_id: version.id });
  dataset = back.dataset;
  assert.deepEqual(dataset.columns, original.columns); assert.deepEqual(dataset.rows, original.rows);
  assert.deepEqual((await call(reader, "versions", { id: dataset.id })).items.map((item: { id: string }) => item.id), [back.replaced_version_id, version.id, csvImport.replaced_version_id], "both the rollback and the initial import keep what they replaced");
  assert.deepEqual(names((await call(writer, "rollback", { id: dataset.id, version_id: back.replaced_version_id })).dataset), changed, "and can be put back");
  dataset = (await call(writer, "rollback", { id: dataset.id, version_id: version.id })).dataset;
  const db = openPartitionLibraryDatabase(home, a.project_id, DATASET_PLUGIN_ID);
  try {
    const sentinel = (await call(writer, "create", { title: "Constraint fixture" })).dataset;
    await call(writer, "artifacts.pin", { subject_id: sentinel.id });
    db.exec("CREATE UNIQUE INDEX fail_dataset_mcp_publication ON molis_fixed_versions ((1))");
    assert.equal((await answer(writer, "artifacts.pin", { subject_id: dataset.id })).isError, true);
    const unchanged = (await call(reader, "get", { id: dataset.id })).dataset;
    assert.deepEqual(unchanged, dataset);
    dataset = (await call(writer, "update", { id: dataset.id, title: "发布后继续编辑", read_version: unchanged.version })).dataset;
    db.exec("DROP INDEX fail_dataset_mcp_publication");
    await call(writer, "delete", { id: sentinel.id });
  } finally { db.close(); }

  const fixed = await call(writer, "artifacts.pin", { subject_id: dataset.id });
  assert.deepEqual([fixed.ordinal, fixed.recovered], [1, false]);
  assert.deepEqual((await call(reader, "get", { id: dataset.id })).dataset, dataset, "pinning leaves the table unchanged");

  // The Host object is closed and rebuilt in this process; the tools reconnect to it.
  await stop(); await start();
  writer = connect("writer", a.project_id); reader = connect("reader", a.project_id);
  const recovered = await call(writer, "artifacts.pin", { subject_id: dataset.id });
  assert.deepEqual(recovered, { ...fixed, recovered: true });
  assert.equal((await call(reader, "list")).items[0].fixed_ordinal, 1);
  const project = new LocalProjectDatabase(a.database_path);
  try {
    const library = openProjectVersionStores(project);
    const artifact = library.artifacts.query.getArtifactVersion(a.project_id, { version_uuid: recovered.artifact.version_uuid })!;
    assert.deepEqual([artifact.title, artifact.content_kind, artifact.content_ref, artifact.payload],
      ["发布后继续编辑", "reference", fixed.artifact.version_uuid, null]);
    const bytes = openAssetBlobStore(home).bytesSync(fixed.artifact.version_uuid);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)).rows, [["一骏", 'first\r\nsecond, "quote"']]);
    assert.deepEqual(library.artifacts.query.listArtifactVersions(a.project_id, artifact.artifact_id), [artifact]);
  } finally { project.close(); }
  const store = openDatasetStore(home, a.project_id);
  try { assert.deepEqual(store.get(dataset.id), dataset); } finally { store.close(); }
  await call(writer, "delete", { id: dataset.id });
  assert.deepEqual((await call(reader, "list")).items, []);
});

import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { lingguangActions } from "@molis-ai/molis-work-plugin-lingguang";
import { serveTestHost, type TestHostServer } from "./fixtures/test-home.js";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";

// RAC-32: three official stdio clients share the single resident Host; restarting that Host preserves the original library.
test("official stdio MCP clients share Lingguang Runtime, scoped grants and persisted results across a Host restart", { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "lingguang-mcp-"));
  let host: MolisWorkLocalHost | undefined, web: TestHostServer | undefined;
  const start = async () => { host = new MolisWorkLocalHost({ homeDirectory: home, completeText: async () => "MCP fixture reply" }); web = await serveTestHost(null, { home, host }); };
  const stop = async () => { await web?.close(); await host?.close(); web = undefined; host = undefined; };
  const clients: Client[] = [];
  const connect = async (project: string, clientId = "writer") => {
    const client = new Client({ name: "external-lingguang", version: "1" }); clients.push(client);
    const transport = new StdioClientTransport({ command: process.execPath,
      args: ["--import", "tsx", fileURLToPath(new URL("./fixtures/lingguang-mcp-server.ts", import.meta.url)), home, web!.origin, project, clientId], stderr: "pipe" });
    let errors = ""; transport.stderr?.on("data", data => { errors += String(data); });
    try { await client.connect(transport); } catch (error) { throw new Error(`${String(error)}\n${errors}`); }
    return client;
  };
  const call = async (client: Client, name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name: `${name}`, arguments: args });
    assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent as any;
  };
  try {
    await start();
    const first = await web!.createProject("Lingguang A", [builtinPluginUuid("lingguang")]), second = await web!.createProject("Lingguang B", [builtinPluginUuid("lingguang")]);
    for (const [clientId, project] of [["writer", first], ["reader", first], ["other", second]] as const) {
      const all = (await web!.inspect(clientId, project.project_id)).filter(view => view.capability_id.startsWith("lingguang."));
      const readsOnly = (view: typeof all[number]) => view.action.permissions.every(permission => permission === "lingguang:read");
      await web!.grant(clientId, project.project_id, clientId === "reader" ? all.filter(readsOnly) : all);
      if (clientId === "reader") await web!.revoke(clientId, project.project_id, all.filter(view => !readsOnly(view)));
    }
    const a = await connect(first.project_id), b = await connect(second.project_id, "other"), reader = await connect(first.project_id, "reader");
    const available = (await a.listTools()).tools;
    for (const { capability_id, action } of [lingguangActions.create, lingguangActions.update, lingguangActions.message]) {
      const tool = available.find(row => row.name === capability_id);
      assert.ok(tool);
      assert.equal(tool.description, action.description, "the MCP client gets the declared model description");
      assert.doesNotMatch(tool.description!, /\p{Script=Han}/u);
    }
    assert.ok(!(await reader.listTools()).tools.some(row => row.name === lingguangActions.message.capability_id));
    // A project named in the arguments is dropped before the handler (W1-b): the spark is made in the connection's own project, never in B.
    const { spark } = await call(a, "lingguang.create", { title: "External", body: "Written through MCP", project_id: "b" });
    assert.equal((await call(reader, "lingguang.get", { id: spark.id })).spark.body, "Written through MCP");
    assert.deepEqual((await call(b, "lingguang.list", {})).items, []);
    assert.equal((await b.callTool({ name: "lingguang.get", arguments: { id: spark.id } })).isError, true);
    assert.equal((await reader.callTool({ name: "lingguang.create", arguments: { title: "Denied" } })).isError, true);
    await call(a, "lingguang.update", { id: spark.id, body: "Updated", expected_updated_at: spark.updated_at });
    const { conversation } = await call(a, "lingguang.conversation.open", { spark_ids: [spark.id] });
    const result = await call(a, "lingguang.conversation.message", { id: conversation.id, body: "Next step?" });
    assert.equal(result.messages.at(-1).role, "assistant");
    const store = openLingguangStore(home, first.project_id);
    try {
      assert.equal(store.get(spark.id).body, "Updated");
      assert.equal(store.conversation(conversation.id).messages.at(-1)?.body, "MCP fixture reply");
    } finally { store.close(); }
    await Promise.all(clients.map(client => client.close()));
    await stop(); await start();
    const restarted = await connect(first.project_id), readerAgain = await connect(first.project_id, "reader");
    assert.deepEqual((await call(restarted, "lingguang.conversation.get", { id: conversation.id })).messages, result.messages);
    const latest = (await call(restarted, "lingguang.get", { id: spark.id })).spark;
    await call(restarted, "lingguang.discard", { ids: [spark.id], expected_updated_at: { [spark.id]: latest.updated_at } });
    assert.deepEqual((await call(readerAgain, "lingguang.list", {})).items, []);
  } finally { await Promise.all(clients.map(client => client.close())); await stop(); await rm(home, { recursive: true, force: true }); }
});

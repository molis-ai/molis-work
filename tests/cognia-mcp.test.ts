import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { COGNIA_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-cognia";
import { openCogniaStore } from "./fixtures/plugin-home-stores.js";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-app-local-host";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";
import { residentMcpGrants } from "./fixtures/resident-mcp-grants.js";

// Allow the loaded Linux shard time for two Homes and four real stdio connections.
// RAC-105-A-16: the resident owns each Home while independent stdio clients exercise the real grants and persistence.
test("standard Cognia MCP clients share real imports and fixed bytes, isolate Home/read grants, and resume after client restart", { timeout: 90_000 }, async t => {
  const logged: HostLogEntry[] = []; t.after(captureHostLog(logged));
  const homes = await Promise.all([openTestHome(t), openTestHome(t)]);
  // Cognia works in a partition (batch 108): each Home's clients are bound to one project that has it.
  const projects = new Map(await Promise.all(homes.map(async home => [home, await home.createProject("Knowledge", [builtinPluginUuid("cognia")])] as const)));
  const clients: Client[] = [];
  const grant = residentMcpGrants();
  const connect = async (resident: TestHome, access = "write") => {
    const actor = `runtime:fixture-${access}`, permissions = access === "read" ? ["cognia:read"] : COGNIA_ACTION_PERMISSIONS.filter(permission => permission !== "model:invoke");
    const project = projects.get(resident)!;
    await grant(resident, project.project_id, actor, "cognia", permissions);
    const client = new Client({ name: "external-cognia", version: "1" }); clients.push(client);
    const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("./fixtures/cognia-mcp-server.ts", import.meta.url)), resident.home, `fixture-${access}`, resident.origin, project.database_path, project.project_id], stderr: "pipe" });
    let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
    try { await client.connect(transport); } catch (error) { throw new Error(`${String(error)}\n${errors}`); }
    return client;
  };
  const tool = (name: string) => molisWorkActionToolName({ capability_id: `cognia.${name}` });
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name: tool(name), arguments: args });
    assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent as any;
  };
  try {
    // Each resident owns a separate Home. Reuse the saved grant only after restarting the first client.
    const a = await connect(homes[0]!);
    const reader = await connect(homes[0]!, "read");
    const b = await connect(homes[1]!);
    t.diagnostic("The two residents and their three stdio clients are connected");
    const tools = (await a.listTools()).tools.map(row => row.name);
    for (const name of ["material.create", "workspace.get", "material.search", "material.download", "import.preview", "import.commit", "draft.save"]) assert.ok(tools.includes(tool(name)));
    assert.ok(!(await reader.listTools()).tools.some(row => row.name === tool("directory.scan")));
    for (const name of ["material.get", "material.update"]) assert.ok(tools.includes(tool(name)));
    const preview = (await call(a, "import.preview", { kind: "markdown", name: "External", files: [{ path: "original.md", data: Buffer.from("# Evidence\nOriginal bytes").toString("base64") }] })).preview;
    await a.close(); const restarted = await connect(homes[0]!);
    t.diagnostic("The writer restarted with its persisted grant and import preview");
    const receipt = (await call(restarted, "import.commit", { preview_id: preview.id })).receipt;
    assert.deepEqual((await call(restarted, "import.commit", { preview_id: preview.id })).receipt, receipt);
    const id = receipt.material_ids[0];
    assert.equal((await call(reader, "material.search", { query: "Evidence" })).items[0].id, id);
    assert.equal(Buffer.from((await call(reader, "material.download", { id, revision: 1 })).data, "base64").toString(), "# Evidence\nOriginal bytes");
    assert.equal((await call(b, "workspace.get")).items.length, 0);
    assert.equal((await reader.callTool({ name: tool("material.create"), arguments: { title: "denied", body: "x" } })).isError, true);
    assert.equal((await reader.callTool({ name: tool("directory.scan"), arguments: { path: homes[0]!.home } })).isError, true);
    // A project named in the arguments is dropped before the handler (W1-b): the read is this connection's own project, the same as without it.
    const named = await restarted.callTool({ name: tool("material.get"), arguments: { id, project_id: "other" } });
    assert.equal(named.isError, false, JSON.stringify(named));
    assert.deepEqual(named.structuredContent, await call(restarted, "material.get", { id }));
    const manual = (await call(restarted, "material.create", { title: "Editable", body: "Original" })).material;
    const before = await call(reader, "material.get", { id: manual.id });
    await call(restarted, "material.update", { id: manual.id, etag: before.etag, title: "Updated", body: "Newest" });
    const staleUpdate = await call(restarted, "material.update", { id: manual.id, etag: before.etag, title: "Stale", body: "Saved LWW" });
    assert.equal(staleUpdate.previous.body, "Newest");
    assert.equal((await call(reader, "material.get", { id: manual.id })).material.body, "Saved LWW");
    await call(restarted, "material.delete", { id: manual.id });
    await call(restarted, "source.delete", { id: receipt.source_id });
    assert.equal((await call(reader, "workspace.get")).items.length, 0);
    assert.equal((await call(reader, "material.get", { id, revision: 1 })).material.body, "# Evidence\nOriginal bytes");
    const store = openCogniaStore(homes[0]!.home, projects.get(homes[0]!)!.project_id); try { assert.equal(store.read(id, 1).body, "# Evidence\nOriginal bytes"); assert.equal(store.materials().length, 0); } finally { store.close(); }
    // Cognia writes in its partition while the project is not open; the project's knowledge then waits for its next search there,
    // which is not a failure to report (it was logged as a scope mismatch after every change).
    assert.deepEqual(logged.filter(entry => entry.fields?.where === "knowledge.catch_up"), [], "a project that is not open is not a catch-up failure");
  } finally { await Promise.all(clients.map(client => client.close())); }
});

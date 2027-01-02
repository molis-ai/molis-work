import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { openPagesStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { openTestHome } from "./fixtures/test-home.js";
import { residentMcpGrants } from "./fixtures/resident-mcp-grants.js";

// W5-01-PAGES-02 / -04: Pages' actions over the official MCP client on the project Runtime, including a failed pin that rolls back before the latest edit is pinned.
// RAC-105-A-16: every MCP client starts a forwarding process, which takes several seconds on a loaded Linux CI runner (30–45 s for the
// whole test at two files at once): the budget only stops a hang, it is not a speed check.
test("official stdio MCP client queries, imports, edits and generates with actual Pages actions across isolated projects", { timeout: 120_000 }, async t => {
  const resident = await openTestHome(t, { host: { completeText: async () => "MCP fixture reply" } }), home = resident.home;
  const projects = { a: await resident.createProject("Pages A", [PAGES_PLUGIN_ID]), b: await resident.createProject("Pages B", [PAGES_PLUGIN_ID]) };
  const grant = residentMcpGrants();
  const clients: Client[] = [];
  const connect = async (project: string, access = "write") => {
    const ref = projects[project as keyof typeof projects], actor = `runtime:fixture-${access}`;
    const permissions = access === "read" ? ["pages:read"] : PAGES_ACTION_PERMISSIONS;
    await grant(resident, ref.project_id, actor, "pages", permissions);
    const client = new Client({ name: "external-pages", version: "1" }); clients.push(client);
    const transport = new StdioClientTransport({ command: process.execPath,
      args: ["--import", "tsx", fileURLToPath(new URL("./fixtures/pages-mcp-server.ts", import.meta.url)), home, ref.project_id, `fixture-${access}`, ref.database_path, resident.origin], stderr: "pipe" });
    let errors = ""; transport.stderr?.on("data", data => { errors += String(data); });
    try { await client.connect(transport); } catch (error) { throw new Error(`${String(error)}\n${errors}`); }
    return client;
  };
  const tool = (name: string) => molisWorkActionToolName({ capability_id: name });
  const call = async (client: Client, name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name: tool(name), arguments: args });
    assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent as any;
  };
  try {
    const a = await connect("a"), b = await connect("b"), reader = await connect("a", "read");
    const available = (await a.listTools()).tools.map(row => row.name);
    for (const name of ["list", "get", "update", "delete", "templates", "folders.create", "folders.update", "folders.delete", "import.preview", "import", "ai", "extract", "artifacts.pin", "documents.import", "generations.list", "generations.get", "generate"]) assert.ok(available.includes(tool(`pages.${name}`)));
    assert.ok(available.includes(tool("pages.create")));
    assert.equal(available.includes(`${tool("pages.create")}__v2`), false);
    assert.equal((await a.callTool({ name: `${tool("pages.create")}__v2`, arguments: { title: "Old binding" } })).isError, true);
    // A project named in the arguments is dropped before the handler (W1-b): the document is made in A, the connection's own project, never in B.
    const { document } = await call(a, "pages.create", { title: "External", project_id: "b", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "MCP content" }] }] } });
    assert.deepEqual((await call(reader, "pages.get", { id: document.id })).document.body, document.body);
    assert.deepEqual((await call(b, "pages.list", {})).items, []);
    assert.equal((await b.callTool({ name: tool("pages.get"), arguments: { id: document.id } })).isError, true);
    assert.equal((await reader.callTool({ name: tool("pages.create"), arguments: { title: "Denied" } })).isError, true);
    assert.deepEqual((await call(a, "pages.list", {})).items.map((page: { id: string }) => page.id), [document.id], "refused calls created nothing");
    assert.deepEqual((await call(b, "pages.list", {})).items, []);
    // An AI source (here MCP) sends the version it read when it rewrites a document. A write on an older read is no longer
    // refused (roadmap item 75): it lands on the latest version, its title written and the body merged by block.
    const updated = (await call(a, "pages.update", { id: document.id, title: "Updated", read_version: document.version })).document;
    const stale = (await call(a, "pages.update", { id: document.id, title: "Stale", read_version: document.version })).document;
    assert.equal(stale.title, "Stale"); assert.equal(stale.version, updated.version + 1);
    assert.deepEqual(stale.body, updated.body, "an older read that sent no body leaves the body as it is");
    assert.equal((await call(a, "pages.update", { id: document.id, title: "Later", read_version: stale.version })).document.title, "Later");
    const result = await call(a, "pages.ai", { id: document.id, command: "summarize", text: "MCP content" });
    assert.equal(result.text, "MCP fixture reply"); assert.equal("stub" in result, false);
    const files = [{ name: "import.md", data: Buffer.from("# Imported\nExternal source").toString("base64") }];
    const preview = await call(a, "pages.import.preview", { files });
    const input = { files, selected_keys: preview.documents.map((page: any) => page.key), request_id: "a0000000-0000-0000-0000-000000000000" };
    const imported = await call(a, "pages.import", input);
    assert.deepEqual((await call(a, "pages.import", input)).documents, imported.documents);
    const reordered = files.map(({ name, data }) => ({ data, name }));
    assert.deepEqual((await call(a, "pages.import", { ...input, files: reordered })).documents, imported.documents);
    const changed = [{ ...files[0]!, data: Buffer.from("Different content").toString("base64") }];
    assert.equal((await a.callTool({ name: tool("pages.import"), arguments: { ...input, files: changed } })).isError, true);
    const parsedInput = { request_id: "external-parsed", request_hash: "confirmed-import", documents: [{ title: "Parsed source", body: document.body }] };
    const parsed = await call(a, "pages.documents.import", parsedInput);
    await call(a, "pages.update", { id: parsed.documents[0].id, title: "Source manually edited", read_version: parsed.documents[0].version });
    assert.equal((await call(a, "pages.documents.import", parsedInput)).documents[0].title, "Source manually edited");
    const generationInput = { request_id: "external-generation", request_hash: "confirmed-snapshot", title: "Generated", instructions: "Keep source boundary",
      inputs: [{ entry_plugin_uuid: builtinPluginUuid("inbox"), entry_id: "external-material", item_id: "external-item", revision: 1, title: "Source", body: "Only a summary was read", url: null,
        source_label: "External fixture", captured_at: "2026-09-25T00:00:00Z", provenance: [] }] };
    assert.equal((await reader.callTool({ name: tool("pages.generate"), arguments: generationInput })).isError, true);
    const generated = await call(a, "pages.generate", generationInput);
    assert.match(JSON.stringify(generated.document.body), /Only a summary was read/);
    const record = (await call(reader, "pages.generations.get", { request_id: generationInput.request_id })).record;
    assert.equal(record.document_id, generated.document.id); assert.equal(record.status, "completed");
    assert.deepEqual(record.inputs, generationInput.inputs);
    assert.equal((await call(reader, "pages.generations.list", {})).items[0].document_id, generated.document.id);
    assert.equal((await call(b, "pages.generations.get", { request_id: generationInput.request_id })).record, null);
    await call(a, "pages.update", { id: generated.document.id, title: "Generated then edited", read_version: generated.document.version });
    await a.close();
    const restarted = await connect("a");
    const store = openPagesStore(home, projects.a.project_id);
    try {
      const persisted = (await call(restarted, "pages.list", {})).items;
      assert.deepEqual(persisted, store.list());
      assert.equal(persisted.length, 4);
      assert.equal(store.get(document.id).title, "Later", "the later write is the one that persists");
      const replay = await call(restarted, "pages.generate", generationInput);
      assert.equal(replay.document.id, generated.document.id); assert.equal(replay.document.title, "Generated then edited"); assert.equal(replay.replayed, true);
    } finally { store.close(); }
    const db = openPartitionLibraryDatabase(home, projects.a.project_id, PAGES_PLUGIN_ID);
    try {
      const sentinel = (await call(restarted, "pages.create", { title: "Published constraint fixture" })).document;
      await call(restarted, "pages.artifacts.pin", { subject_id: sentinel.id });
      db.exec("CREATE UNIQUE INDEX fail_mcp_publication ON molis_fixed_versions ((1))");
      const before = (await call(reader, "pages.get", { id: document.id })).document;
      const failed = await restarted.callTool({ name: tool("pages.artifacts.pin"), arguments: { subject_id: document.id } });
      assert.equal(failed.isError, true);
      assert.match(JSON.stringify(failed.content), /actions\.execution_failed/);
      assert.doesNotMatch(JSON.stringify(failed.content), /UNIQUE|constraint|molis_fixed_versions/, "the database's own words do not reach an MCP client (C-02)");
      const unchanged = (await call(reader, "pages.get", { id: document.id })).document;
      assert.deepEqual(unchanged, before);
      assert.deepEqual(db.prepare("SELECT version_uuid FROM molis_fixed_versions WHERE object_id = ?").all(document.id), []);
      await call(restarted, "pages.update", { id: document.id, title: "Edited during recovery", read_version: unchanged.version });
      db.exec("DROP INDEX fail_mcp_publication");
      await call(restarted, "pages.delete", { id: sentinel.id });
    } finally { db.close(); }
    await restarted.close();
    const recovering = await connect("a");
    // Reconnecting the client leaves the one resident and its Pages instance running.
    await call(recovering, "pages.list", {});
    const recovered = await call(recovering, "pages.artifacts.pin", { subject_id: document.id });
    assert.equal(recovered.recovered, false); assert.equal(recovered.ordinal, 1);
    const kept = (await call(reader, "pages.get", { id: document.id })).document;
    assert.equal(kept.title, "Edited during recovery"); assert.equal("publication_pending" in kept, false);
    const saved = openPagesStore(home, projects.a.project_id);
    const library = openPartitionLibraryDatabase(home, projects.a.project_id, PAGES_PLUGIN_ID);
    try {
      const fixed = library.prepare("SELECT version_uuid, ordinal FROM molis_fixed_versions WHERE object_id = ?").all(document.id) as { version_uuid: string; ordinal: number }[];
      assert.deepEqual(fixed.map(row => [row.version_uuid, row.ordinal]), [[recovered.artifact.version_uuid, 1]]);
      assert.deepEqual(kept, { ...saved.get(document.id), fixed_ordinal: 1 });
    } finally { saved.close(); library.close(); }
    await call(recovering, "pages.delete", { id: document.id });
    assert.equal((await call(reader, "pages.list", {})).items.length, 3);
  } finally { await Promise.all(clients.map(client => client.close())); }
});

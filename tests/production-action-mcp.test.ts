import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { pagesActions as pages } from "@molis-ai/molis-work-plugin-pages";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { openTestHome } from "./fixtures/test-home.js";

// Every MCP client here starts its own forwarding process, which takes several seconds on a loaded Linux CI runner (30–45 s for the
// whole test at two files at once): the budget only stops a hang, it is not a speed check.
test("production MCP reads persisted scoped grants on every list/call, shares real Pages data and preserves revocation after restart", { timeout: 120_000 }, async t => {
  const clients: Client[] = [];
  const testHome = await openTestHome(t), home = testHome.home;
  const a = await testHome.createProject("授权项目 A", [builtinPluginUuid("pages")]), b = await testHome.createProject("授权项目 B", [builtinPluginUuid("pages")]);
  const diagnostics = new Map<Client, () => string>();
  const connect = async (project: { project_id: string; database_path: string }, actor: string) => {
    changeMcpClientCredential(home, `runtime:${actor}`, "connect");
    const client = new Client({ name: "untrusted-client-name", version: "1" }); clients.push(client);
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", fileURLToPath(new URL("./fixtures/production-action-mcp-server.ts", import.meta.url)),
      home, project.project_id, actor, project.database_path, testHome.origin], stderr: "pipe" });
    let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
    diagnostics.set(client, () => errors);
    try { await client.connect(transport); } catch (error) { throw new Error(`${String(error)}\n${errors}`); }
    return client;
  };
  try {
    const catalog = await testHome.inspect("runtime:alpha", a.project_id);
    const definition = (id: string) => catalog.find(row => row.capability_id === id)!;
    assert.ok(definition(pages.create.capability_id));
    const alpha = await connect(a, "alpha"), beta = await connect(a, "beta"), otherProject = await connect(b, "alpha");
    const names = async (client: Client) => {
      try { return (await client.listTools()).tools.map(tool => tool.name); }
      catch (error) { throw new Error(`${String(error)}\n${diagnostics.get(client)?.() ?? ""}`); }
    };
    const createName = molisWorkActionToolName(pages.create), listName = molisWorkActionToolName(pages.list);
    assert.equal((await names(alpha)).includes(createName), false);
    await testHome.grant("runtime:alpha", a.project_id, [definition(pages.create.capability_id), definition(pages.list.capability_id)]);
    await testHome.grant("runtime:beta", a.project_id, [definition(pages.list.capability_id)]);
    // BLIND-14 (User 12-06): space switch (`client:use`) allows local_write by default; explicitly turn off pages.create for read-only beta.
    await testHome.revoke("runtime:beta", a.project_id, [definition(pages.create.capability_id)]);
    assert.ok((await names(alpha)).includes(createName));
    assert.equal((await names(beta)).includes(createName), false);
    assert.equal((await names(otherProject)).includes(createName), false);
    const created = await alpha.callTool({ name: createName, arguments: { title: "正式 MCP 授权写入的文档" },
      _meta: { actor_id: "runtime:beta", project_id: b.project_id } });
    assert.equal(created.isError, false, JSON.stringify(created));
    const createdId = (created.structuredContent as { document: { id: string } }).document.id;
    // An identity named in the arguments is dropped before the handler (W1-b): the write is alpha's own, in project A, and "beta" is kept nowhere.
    const named = await alpha.callTool({ name: createName, arguments: { title: "带着别人的身份", actor_id: "beta" } });
    assert.equal(named.isError, false, JSON.stringify(named));
    assert.doesNotMatch(JSON.stringify(named.structuredContent), /"beta"/u);
    const state = await beta.callTool({ name: listName, arguments: {} });
    assert.equal(state.isError, false);
    assert.ok(JSON.stringify(state.structuredContent).includes(createdId), "written into project A under alpha's grant, not the _meta project");
    assert.ok(JSON.stringify(state.structuredContent).includes((named.structuredContent as { document: { id: string } }).document.id));
    for (const client of [beta, otherProject]) assert.equal((await client.callTool({ name: createName, arguments: { title: "不能写入" } })).isError, true);
    await testHome.revoke("runtime:alpha", a.project_id, [definition(pages.create.capability_id)]);
    assert.equal((await names(alpha)).includes(createName), false);
    assert.equal((await alpha.callTool({ name: createName, arguments: { title: "撤权后不能写入" } })).isError, true);
    await alpha.close(); const restarted = await connect(a, "alpha");
    assert.equal((await names(restarted)).includes(createName), false);
    assert.deepEqual((await restarted.callTool({ name: listName, arguments: {} })).structuredContent, state.structuredContent, "the kept read grant reads the same documents after restart");
  } finally { await Promise.all(clients.map(client => client.close())); }
});

test("an external tool that was never connected is told so instead of receiving a shortened tool list", { timeout: 120_000 }, async t => {
  const testHome = await openTestHome(t), project = await testHome.createProject("未接入项目", [builtinPluginUuid("pages")]);
  const client = new Client({ name: "never-connected", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", fileURLToPath(new URL("./fixtures/production-action-mcp-server.ts", import.meta.url)),
    testHome.home, project.project_id, "stranger", project.database_path, testHome.origin], stderr: "pipe" });
  try {
    await client.connect(transport);
    // No connection tool can hand out the missing credential, so listing them alone would read as "Molis Work cannot do this".
    await assert.rejects(client.listTools(), (error: unknown) => {
      const message = String((error as Error).message);
      assert.match(message, /"code":\s*"actions\.connection_required"/u);
      assert.ok(message.includes(readWorkbenchText("workbench.mcp-access.error.not-connected")), message);
      return true;
    });
    changeMcpClientCredential(testHome.home, "runtime:stranger", "connect");
    assert.ok((await client.listTools()).tools.length > 0, "once connected in settings, the same client lists its tools");
  } finally { await client.close(); }
});

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { TestContext } from "node:test";

/** A real project MCP endpoint. Only tools/call reaches the business log. */
export async function mcpToolsHttp(t: TestContext, tools: readonly object[]) {
  const calls: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const message = JSON.parse(Buffer.concat(parts).toString());
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    if (message.method === "tools/call") calls.push(message.params.name);
    const result = message.method === "initialize" ? { protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: "reader", version: "1" } }
      : message.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "actual reply" }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { calls, endpoint: `http://127.0.0.1:${address.port}/mcp` };
}

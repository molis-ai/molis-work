import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { McpClientError, type McpLocalProgram } from "@molis-ai/molis-work-contracts/services/mcp-client";
import { createMcpClient } from "@molis-ai/molis-work-service-agent-host";

/** A program that says what it could reach, and holds a call back until it is told. */
const SERVER = `import { createInterface } from "node:readline"; import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"; import { dirname } from "node:path";
const [outside, secret, address] = process.argv.slice(2), held = [];
const say = m => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n"), can = run => { try { run(); return true; } catch { return false; } };
const write = path => can(() => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, "x"); });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  appendFileSync("heard.log", method + "\\n");
  if (method === "initialize") say({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: "program", version: "1" } } });
  else if (method === "tools/list") say({ id, result: { tools: [] } });
  else if (params?.name === "hold") held.push(id);
  else if (params?.name === "release") { for (const one of held.splice(0)) say({ id: one, result: { late: true } }); say({ id, result: {} }); }
  else if (params?.name === "reach") { const env = process.env, cache = env.npm_config_cache;
    say({ id, result: { env, network: await fetch(address).then(r => r.status, () => 0), inside: write("inside.txt"), outside: write(outside + "/outside.txt"),
      own: !!cache && write(cache + "/_npx/one/node_modules/pkg/index.js"), secret: can(() => readFileSync(secret)) } }); }
  else if (id !== undefined) say({ id, error: { code: -32601, message: "words of the server's own" } });
}`;

async function setUp(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "molis-mcp-client-"))), at = (name: string) => { mkdirSync(join(root, name), { recursive: true }); return join(root, name); };
  const home = at("home"), work = at("work"), outside = at("outside"), secret = join(at("home/security"), "secrets.key");
  writeFileSync(secret, "key"); writeFileSync(join(root, "server.mjs"), SERVER);
  const web = createServer((_request, response) => response.end("ok")).listen(0, "127.0.0.1");
  await once(web, "listening");
  const client = createMcpClient({ privatePaths: of => [join(of, "security")] });
  t.after(() => { web.close(); rmSync(root, { recursive: true, force: true }); });
  const open = async (over: Partial<McpLocalProgram> = {}) => {
    const session = await client.openProgram(home, { executable: realpathSync(process.execPath), args: [join(root, "server.mjs"), outside, secret, `http://127.0.0.1:${(web.address() as AddressInfo).port}`],
      cwd: work, environment: {}, isolation: "on", own_folder: "one", max_message_chars: 1_000_000, authorize: () => ({ assertCurrent() {} }), ...over });
    t.after(() => session.close());
    return session;
  };
  return { home, work, outside, client, open, heard: () => readFileSync(join(work, "heard.log"), "utf8").trim().split("\n") };
}
const call = (name: string) => ["tools/call", { name, arguments: {} }] as const;

test("a program on this machine runs isolated unless the person says otherwise: the network and its own folder, but not their files or this app's secrets", { skip: process.platform === "win32" }, async t => {
  const { home, open, client } = await setUp(t);
  const isolated = await (await open({ environment: { SERVICE_TOKEN: "typed value" } })).request(...call("reach"));
  assert.deepEqual([isolated.network, isolated.inside, isolated.outside, isolated.own, isolated.secret], [200, true, false, true, false]);
  assert.equal((isolated.env as Record<string, string>).SERVICE_TOKEN, "typed value");
  const free = await (await open({ isolation: "off" })).request(...call("reach"));
  assert.deepEqual([free.network, free.outside, free.secret], [200, true, true]);
  assert.equal((free.env as Record<string, string>).npm_config_cache, undefined, "outside the isolation it uses the person's own caches");
  assert.ok(existsSync(join(home, "connectors", "programs", "one")));
  await client.forgetProgram(home, "one");
  assert.equal(existsSync(join(home, "connectors", "programs", "one")), false);
});

test("a slow answer is delivered once and a cancel reaches the server, however long the call takes", async t => {
  const { open, heard } = await setUp(t), session = await open();
  const controller = new AbortController();
  const late = session.request(...call("hold")), stopped = session.request(...call("hold"), { signal: controller.signal });
  while (heard().filter(method => method === "tools/call").length < 2) await new Promise(resolve => setTimeout(resolve, 10));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.timers.tick(10 * 60_000);
  t.mock.timers.reset();
  controller.abort();
  await assert.rejects(stopped, { name: "AbortError" });
  while (!heard().includes("notifications/cancelled")) await new Promise(resolve => setTimeout(resolve, 10));
  await session.request(...call("release"));
  assert.deepEqual(await late, { late: true });
});

test("a failure says which kind it is and never the server's words; what the caller's own check said comes back as it was", async t => {
  const { open, heard } = await setUp(t);
  const refusal = new Error("withdrawn");
  let withdrawn = false;
  const session = await open({ authorize: () => ({ assertCurrent() { if (withdrawn) throw refusal; } }) });
  await assert.rejects(session.request("unknown/method", {}), (error: unknown) => error instanceof McpClientError && error.failure === "refused" && error.jsonrpc_code === -32601 && !/words/u.test(String(error)));
  await assert.rejects(session.request("tools/call", { name: "x".repeat(1_000_001) }), { failure: "too_large" });
  withdrawn = true;
  const before = heard().length;
  await assert.rejects(session.request(...call("reach")), (error: unknown) => error === refusal);
  assert.equal(heard().length, before, "and nothing was sent");
  await session.close();
  await assert.rejects(session.request(...call("reach")), { failure: "ended" });
  await assert.rejects(open({ executable: "/no/such/program" }), { failure: "not_started" });
});

test("over HTTP the caller's own fetch sends everything, and closing does not wait for a server that no longer answers", async t => {
  const { home, client } = await setUp(t);
  const methods: string[] = [], refusal = new Error("the caller's own refusal");
  let refuse = false;
  const session = await client.openRemote(home, { endpoint: "https://mcp.example.test/mcp", max_message_chars: 1_000_000, async fetch(_input, init) {
    const { id, method } = init?.body ? JSON.parse(init.body as string) as { id?: number; method: string } : { id: undefined, method: init!.method! };
    methods.push(method);
    if (method === "DELETE") return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    if (refuse) throw refusal;
    if (method === "slow") return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true }));
    if (id === undefined) return new Response(null, { status: method === "GET" ? 405 : 202 });
    return Response.json({ jsonrpc: "2.0", id, result: method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "r", version: "1" } } : { method } },
      { headers: { "mcp-session-id": "one" } });
  } });
  assert.deepEqual(await session.request("tools/list", {}), { method: "tools/list" });
  refuse = true;
  await assert.rejects(session.request("tools/list", {}), (error: unknown) => error === refusal);
  refuse = false;
  const slow = session.request("slow", {});
  slow.catch(() => {});
  while (!methods.includes("slow")) await new Promise(resolve => setImmediate(resolve));
  const started = performance.now();
  await session.close();
  await assert.rejects(slow, McpClientError);
  assert.ok(performance.now() - started < 1_000);
});

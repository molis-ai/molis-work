import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentReviewQueue, createMcpClient, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { MCP_FIXTURE } from "./fixtures/mcp-notes-server.js";
import { isolateProxyEnvironment } from "./fixtures/source-network.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// One local program, two places to add it: for oneself (External connections) and for a project (Coding). It reaches its service, and what it
// downloads on the way, as this computer does, whichever it was (J-2).

const SETTINGS = { HTTPS_PROXY: "http://proxy.corp:8080", NO_PROXY: "corp.com", NODE_EXTRA_CA_CERTS: "/etc/corp.pem", SSL_CERT_FILE: "/etc/corp-bundle.pem" };

test("a local program goes through this computer's proxy and trusts its certificates, added for oneself or for a project", { skip: process.platform === "win32", timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-mcp-network-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "server.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync("env.json", JSON.stringify(process.env));\n${MCP_FIXTURE}`);
  const before = Object.fromEntries(["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "HOST_PRIVATE"].map(name => [name, process.env[name]]));
  t.after(() => { for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  isolateProxyEnvironment(t);
  // The one with a sign-in in its address stays with the Host, as does everything that is not about the network.
  Object.assign(process.env, SETTINGS, { HTTP_PROXY: "http://person:secret@proxy.corp:8080", HOST_PRIVATE: "stays" });
  const received = async () => {
    const env = JSON.parse(await readFile(join(root, "env.json"), "utf8")) as Record<string, string>;
    await rm(join(root, "env.json"));
    return Object.fromEntries([...Object.keys(SETTINGS), "HTTP_PROXY", "HOST_PRIVATE"].map(name => [name, env[name]]));
  };
  const expected = { ...SETTINGS, HTTP_PROXY: undefined, HOST_PRIVATE: undefined };

  const session = await createMcpClient({ privatePaths: () => [] }).openProgram(join(root, "home"), { executable: await realpath(process.execPath), args: ["server.mjs"], cwd: root, environment: {},
    isolation: "if-available", own_folder: "one", max_message_chars: 1_000_000, authorize: () => ({ assertCurrent() {} }) });
  await session.close();
  assert.deepEqual(await received(), expected);

  const permissions = testPermissionService({ cautious: [] });
  const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.mcp-network", appVersion: "1.0.0" }, reviewQueue: new AgentReviewQueue({ permissions }),
    storageRoot: join(root, "runtime"), modelConfiguration: async () => null, resolveCredential: () => "" });
  t.after(() => adapter.close());
  const owner = { project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
  const saved = await adapter.mcpLibrary!.save(owner, { expected_version: 0, label: "Local", transport: "stdio", enabled: true, connect_timeout_ms: 5000, idle_timeout_ms: 5000,
    directory: { canonical_path: root, realpath_verified: true }, executable: process.execPath, argv: ["server.mjs"] });
  await adapter.mcpLibrary!.control(owner, saved.id, "connect");
  assert.deepEqual(await received(), expected);
});

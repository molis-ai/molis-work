import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LocalMcpServer } from "@molis-ai/molis-work-app-local-host";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";

/*
 * Audit 2026-12-21, F3: one MCP process answers a client's calls side by side. The connection of its session is the one thing they share, so a
 * call never runs in another session's project, and a tool that changes the connection waits for the calls that use it.
 */

const where: ActionDefinition<{ wait?: boolean }, { project: string }> = {
  capability_id: "fixture.concurrent.where", operation: "query", action: {
    title: "Where", description: "Answers the project the call ran in", kind: "query", effect: "read", scope: "project",
    audiences: ["mcp"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { wait: { type: "boolean" } } },
    output_schema: { type: "object", properties: { project: { type: "string" } }, required: ["project"] },
  },
};
const tool = molisWorkActionToolName(where);
type Reply = { isError?: boolean; content: Array<{ text: string }>; structuredContent?: { project: string } };

async function fixture(t: TestContext, mode: "resident" | "embedded") {
  const running = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), servers: LocalMcpServer[] = [];
  // Before the Home's own cleanup, which waits for the calls under way.
  t.after(async () => { release.resolve(); await Promise.all(servers.map(server => server.close())); });
  const home = await openTestHome(t);
  const projects = [await home.createProject("First"), await home.createProject("Second")] as const;
  for (const project of projects) {
    await home.host.withProject(project.reference, () => {
      home.host.actionRegistry(project.reference).registerProvider({
        provider: { provider_id: "concurrent-fixture", title: "Concurrent fixture", kind: "plugin", plugin_id: "1a6d3a51-6b7c-4c0e-9f0a-0a7d1c1c9a11" },
        definitions: [where], handlers: [{ ...where, handle: async (caller, input) => {
          if ((input as { wait?: boolean }).wait) { running.resolve(); await release.promise; }
          return { project: caller.project_id! };
        } }],
      });
    });
    await home.grant("runtime:codex", project.project_id, [where]);
  }
  /** A process of the client's own, as a launcher starts one: it has restored no connection yet. */
  const start = () => {
    const server = new LocalMcpServer(home.withCatalog, "runtime", null, { homeDirectory: home.home, webBaseUrl: home.origin,
      runtimeContext: { runtime_id: "codex", stable_work_context_id: "session-one", host_declares_stable: true } },
    mode === "embedded" ? home.host : undefined, mode === "resident" ? home.origin : undefined);
    servers.push(server);
    let id = 0;
    const call = async (name: string, args: Record<string, unknown>, session?: string) => (await server.handleMessage({ jsonrpc: "2.0", id: ++id, method: "tools/call",
      params: { name, arguments: args, ...(session ? { _meta: { "molis-work/sessionId": session } } : {}) } }) as { result: Reply }).result;
    /** The project one call ran in; a refusal fails with its own words. */
    const project = async (args: { wait?: boolean } = {}, session?: string) => {
      const reply = await call(tool, args, session);
      assert.ok(!reply.isError, reply.content[0]?.text);
      return reply.structuredContent!.project;
    };
    const bind = async (projectId: string, session?: string) => {
      const reply = await call("molis_work_v1_context_bind", { project_id: projectId, binding_scope: "session" }, session);
      assert.ok(!reply.isError, reply.content[0]?.text);
    };
    const list = async (session?: string) => {
      const reply = await call("molis_work_v1_context_list_projects", {}, session);
      assert.ok(!reply.isError, reply.content[0]?.text);
      return (JSON.parse(reply.content[0]!.text) as { projects: Array<{ project_id: string }> }).projects.map(project => project.project_id);
    };
    return { server, project, bind, list };
  };
  return { projects: projects.map(project => project.project_id) as [string, string], start, running: running.promise, release: release.resolve };
}

for (const mode of ["resident", "embedded"] as const) {
  test(`F3 ${mode}: calls sent together before the session's connection is restored all run in its project`, { timeout: 60_000 }, async t => {
    const f = await fixture(t, mode);
    await f.start().bind(f.projects[0]);
    const fresh = f.start();
    assert.deepEqual(await Promise.all(Array.from({ length: 6 }, () => fresh.project())), Array(6).fill(f.projects[0]));
  });

  test(`F3 ${mode}: a running call holds up neither another call nor a list, and a tool that changes the connection waits for it`, { timeout: 60_000 }, async t => {
    const f = await fixture(t, mode), client = f.start();
    await client.bind(f.projects[0]);
    const slow = client.project({ wait: true });
    await f.running;
    assert.equal(await client.project(), f.projects[0], "a second call is answered while the first runs");
    const listed = await client.server.handleMessage({ jsonrpc: "2.0", id: 90, method: "tools/list" }) as { result: { tools: Array<{ name: string }> } };
    assert.ok(listed.result.tools.some(entry => entry.name === tool));
    assert.deepEqual((await client.list()).sort(), [...f.projects].sort(), "the projects are listed");
    // A session that is connected to nothing says so in its own list; the call another session runs is not touched.
    assert.deepEqual((await client.list("session-unbound")).sort(), [...f.projects].sort());
    let rebound = false;
    const binding = client.bind(f.projects[1]).then(() => { rebound = true; });
    const after = client.project();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(rebound, false, "the connection does not change under a running call");
    f.release();
    assert.equal(await slow, f.projects[0], "the running call finishes in the project it began in");
    await binding;
    assert.equal(await after, f.projects[1], "a call sent after the change runs in the new project");
  });

  test(`F3 ${mode}: calls of two sessions sent together each run in their own session's project`, { timeout: 60_000 }, async t => {
    const f = await fixture(t, mode), client = f.start();
    await client.bind(f.projects[0], "session-a");
    await client.bind(f.projects[1], "session-b");
    const sessions = Array.from({ length: 8 }, (_, index) => index % 2);
    const ran = await Promise.all(sessions.map(index => client.project({}, index ? "session-b" : "session-a")));
    assert.deepEqual(ran, sessions.map(index => f.projects[index]));
  });
}

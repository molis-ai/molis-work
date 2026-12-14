import { declaredPrompts } from "./fixtures/agent-prompts.js";
// Stage 3e-0b of specs/ai-input-receipts: the parent that hands its children their own directories (Coding's writers) may
// say how it handles a supplement. It holds the writing tools only to hand them to its children (its own directory is read-only
// in the runtime; tests/prologue-writer-authority.test.ts asserts those refusals) and still holds no other tool that runs anything.
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

function ended(): Response {
  const frames = [
    { type: "message_start", message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "好的。" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

test("RCPT-365, 3e-0b: the writers parent cannot hold a tool beyond reading, dispatching and what its children write with; with its own tools it starts", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-workspace-parent-"));
  const parent = join(root, "parent"), child = join(root, "a");
  for (const directory of [parent, child]) await mkdir(directory);
  let calls = 0, offered: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    calls++; const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    offered = (body.tools ?? []).map((tool: { name: string }) => tool.name);
    return ended();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "70a89833-37c4-44a8-b376-35b33453a053", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close?.(); await rm(root, { recursive: true, force: true }); });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: parent, realpath_verified: true };
  const request = async () => ({ ...owner, session: await adapter.createSession({ ...owner, directory, title: "Parallel" }), directory, role_id: "writers", task: "Two changes.",
    subagent_workspaces: [{ worktree_id: "writer-a", directory: { canonical_path: child, realpath_verified: true } }] });
  const authority = (manifest: typeof codingAgentManifest) => ({ manifest, prompts: codingPrompts, authorizedDirectories: [parent],
    worktrees: async () => [{ worktree_id: "writer-a", canonical_path: child }] });

  for (const tool of ["start-command", "command-stop"]) {
    const manifest = structuredClone(codingAgentManifest), role = manifest.roles.find(one => one.role_id === "writers")!;
    role.host_tools = [...role.host_tools!, tool];
    await assert.rejects(host.start("prologue", await request(), authority(manifest)), (error: Error & { code?: string }) => error.code === "agent.role_execution_exceeded" && /独立目录协调者只能读取和分派/u.test(error.message),
      `RCPT-365 a writers parent holding ${tool} is refused as a role exceeding what it may hold`);
  }
  assert.equal(calls, 0, "RCPT-365 refused before any model call");

  const handle = await host.start("prologue", await request(), authority(codingAgentManifest));
  for (const deadline = Date.now() + 30_000; !["completed", "failed", "cancelled", "stopped"].includes((await adapter.read(handle.ref)).phase);) {
    assert.ok(Date.now() < deadline, "the round ends"); await new Promise(resolve => setTimeout(resolve, 25));
  }
  const view = await adapter.read(handle.ref);
  assert.equal(view.phase, "completed", JSON.stringify({ stop: view.stop_reason, error: (view as { error?: unknown }).error }));
  assert.ok(offered.includes("ask-user") && !offered.some(name => name === "start-command" || name === "command-stop"), `RCPT-365 the writers round is offered its own tools only: ${offered}`);
});

import { declaredPrompts } from "./fixtures/agent-prompts.js";
// Stage 3e-0b of specs/ai-input-receipts, RCPT-365 as decided again in 62-1A (2026-12-15): the parent that hands its children their
// own directories (Coding's writers) holds no list of its own. It is read-only, so its own directory is read-only in the runtime:
// whatever tool it holds, a write, an edit or a command there (a background one included) is refused by the directory itself.
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, rm } from "node:fs/promises";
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

test("RCPT-365, 3e-0b: a writers parent may hold a background command, but its own read-only directory refuses it and runs nothing", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-workspace-parent-"));
  const parent = join(root, "parent"), child = join(root, "a");
  for (const directory of [parent, child]) await mkdir(directory);
  const requests: { tools?: { name: string }[]; messages: { role: string; content: unknown }[] }[] = [];
  const probes = [
    { name: "start-command", input: { executable: "sh", argv: ["-c", "echo PARENT > started.txt"] } },
    { name: "write", input: { path: "written.txt", text: "PARENT WRITE\n" } },
  ];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    const probe = probes[requests.length - 1];
    return probe ? cogniaScriptedResponse(probe) : ended();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "70a89833-37c4-44a8-b376-35b33453a053", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close?.(); await rm(root, { recursive: true, force: true }); });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: parent, realpath_verified: true };
  const manifest = structuredClone(codingAgentManifest), role = manifest.roles.find(one => one.role_id === "writers")!;
  assert.equal(role.execution, "read-only");
  role.host_tools = [...role.host_tools!, "start-command", "command-stop"];
  const handle = await host.start("prologue", { ...owner, session: await adapter.createSession({ ...owner, title: "Parallel" }), directory, role_id: "writers", task: "Two changes.",
    subagent_workspaces: [{ worktree_id: "writer-a", directory: { canonical_path: child, realpath_verified: true } }] },
  { manifest, prompts: codingPrompts, authorizedDirectories: [parent], worktrees: async () => [{ worktree_id: "writer-a", canonical_path: child }] });
  for (const deadline = Date.now() + 30_000; !["completed", "failed", "cancelled", "stopped"].includes((await adapter.read(handle.ref)).phase);) {
    assert.ok(Date.now() < deadline, "the round ends"); await new Promise(resolve => setTimeout(resolve, 25));
  }
  const view = await adapter.read(handle.ref);
  assert.equal(view.phase, "completed", JSON.stringify({ stop: view.stop_reason, error: (view as { error?: unknown }).error }));
  assert.ok(requests[0]!.tools!.some(tool => tool.name === "start-command"), "the parent is offered the tool it holds");
  // Each call is answered by the directory itself, not by a review: nothing runs, nothing is written, nothing is asked.
  const results = requests.slice(1, 3).map(request => JSON.stringify(request.messages.at(-1)?.content));
  assert.match(results[0]!, /COMMAND_DENIED: .*may not run commands\./u, results[0]);
  assert.match(results[1]!, /COMMAND_DENIED: .*may not change files\./u, results[1]);
  for (const name of ["started.txt", "written.txt"]) await assert.rejects(access(join(parent, name)), { code: "ENOENT" }, name);
  assert.equal(queue.list("b").length, 0, "the refused operations never reach a person as something to approve");
});

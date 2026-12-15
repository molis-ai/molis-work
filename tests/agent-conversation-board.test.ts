import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentConversationBoardView, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + randomUUID(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};

// 91-2T: the conversation board a page shows is the board the AI works on, read by the Host. The AI here takes up a step and
// finishes its round without writing a single note, and the board still says who holds what, where each stands and since when.
test("with no note from the AI, the conversation board still shows who holds each task, where it stands and since when", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-conversation-board-"));
  const home = await mkdtemp(join(tmpdir(), "molis-conversation-board-home-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  const run = Promise.withResolvers<AgentRunRef>();
  let during: AgentConversationBoardView | undefined, turn = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.tools?.length) return response('{"selections":[]}');
    const board = (await adapter.read(await run.promise)).step_board!;
    switch (++turn) {
      case 1: return response("", { name: "board-open", input: { node: `plan-${board.plan}.step-1` } });
      case 2: during = await adapter.conversationBoard!.read(session); return response("写好了。");
      default: return response("写好了。");
    }
  });
  const adapter = await createPrologueNodeAdapter({
    budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "60b14a55-d147-43c6-bb07-01a4e6ae4aaf", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(() => adapter.close());
  const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const host = new AgentHost({ prompts: await registeredCodingPrompts(home, owner.plugin_id), permissions: testPermissionService() });
  host.register(adapter);
  const directory = { canonical_path: root, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, directory, title: "志愿者提醒" });

  // A page follows the board from before the round starts: what it has first is the empty board, then each change in order.
  const frames: AgentConversationBoardView[] = [];
  let failures = 0;
  const stop = adapter.conversationBoard!.observe(session, view => frames.push(view), () => failures++);
  t.after(stop);
  await until(() => frames.length > 0);
  assert.deepEqual(frames[0]!.tasks, []);

  const plan = { source: { version_uuid: randomUUID() }, title: "写志愿者提醒",
    steps: [{ id: "step-1", title: "写提醒", acceptance: "提醒写好" }, { id: "step-2", title: "发出去", acceptance: "发给全部志愿者" }] };
  const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "写志愿者提醒。", execution_plan: plan,
    text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] },
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
  run.resolve(started.ref);
  const done = await until(async () => { const view = await adapter.read(started.ref); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined; });
  assert.equal(done.phase, "completed", done.stop_reason);

  // While the round held the step: this conversation holds it, it is under way, and it has started; the next one waits on it.
  const [writing, sending] = during!.tasks;
  assert.equal(writing!.state, "running");
  assert.deepEqual(writing!.holder, { kind: "session", relation: "self", session_id: session.session_id });
  assert.equal(writing!.attempt?.session_id, session.session_id);
  assert.equal(writing!.attempt?.run_id, started.ref.run_id);
  assert.deepEqual(writing!.attempt?.commands, []);
  assert.equal(typeof writing!.started_at_ms, "number");
  assert.equal(sending!.state, "queued");
  assert.equal(sending!.started_at_ms, undefined);
  // The titles are the confirmed plan's, not words the model wrote on the board.
  assert.deepEqual(during!.tasks.map(task => [task.title, task.title_from]), [["写提醒", "host"], ["发出去", "host"]]);

  // The page saw the same board, version by version, and never an old one after a newer one.
  const versions = frames.map(view => view.version);
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b));
  assert.equal(new Set(versions).size, versions.length);
  assert.equal(failures, 0);
  const now = await adapter.conversationBoard!.read(session);
  await until(() => frames.at(-1)!.version === now.version);
  assert.deepEqual(frames.at(-1), now);

  // Leaving stops it: no frame after.
  stop();
  const seen = frames.length;
  await adapter.conversationBoard!.read(session);
  assert.equal(frames.length, seen);
});

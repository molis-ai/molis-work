import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const response = (text: string) => {
  const events: string[] = [], emit = (type: string, value: unknown) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...(value as object) })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};

test("deleting a project purges its conversations for good and leaves other projects' alone; taking one off its board keeps it until its project goes", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-conversation-removal-"));
  const modelEndpoint = await loopbackModel(t, async () => response("看过了。"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    const lifecycle = adapter.sessionLifecycle!;
    const directory = { canonical_path: root, realpath_verified: true }, authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
    const owner = (project_id: string) => ({ project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" });
    const [ran, idle] = await Promise.all(["跑过一轮", "没跑过"].map(title => adapter.createSession({ ...owner("gone"), title })));
    const [kept, removed] = await Promise.all(["别的项目", "单独删掉"].map(title => adapter.createSession({ ...owner("kept"), title })));
    const run = await host.start("prologue", { ...owner("gone"), session: ran, directory, role_id: "reader", task: "看看这个目录" } as never, authority);
    for (const deadline = Date.now() + 10_000; (await adapter.projectBoard!.read("gone")).items.some(item => item.state === "running");) {
      if (Date.now() > deadline) throw new Error("the round never ended"); await new Promise(resolve => setTimeout(resolve, 20));
    }
    void run;
    const ref = (session: { session_id: string }) => ({ runtime_id: "prologue", session_id: session.session_id });

    // The project goes: both of its conversations go for good, whether a round ran in them or not.
    await lifecycle.removeProject("gone");
    for (const session of [ran, idle]) {
      await assert.rejects(lifecycle.read(ref(session)), { code: "agent.session_unknown" });
      assert.equal(await lifecycle.readOwner!(ref(session)), undefined, "its Host index went with it");
    }
    assert.deepEqual((await adapter.projectBoard!.read("gone")).items, []);
    // Running it again (a deletion picked up by the next Host) finds nothing left to do.
    await lifecycle.removeProject("gone");

    // One conversation alone goes for good the same way, its round along with it, and the rest of its project stays. Asked again, there is nothing left to do.
    const alone = await adapter.createSession({ ...owner("kept"), title: "只删这一段" });
    await host.start("prologue", { ...owner("kept"), session: alone, directory, role_id: "reader", task: "看看这个目录" } as never, authority);
    for (const deadline = Date.now() + 10_000; (await adapter.projectBoard!.read("kept")).items.some(item => item.state === "running");) {
      if (Date.now() > deadline) throw new Error("the round never ended"); await new Promise(resolve => setTimeout(resolve, 20));
    }
    await lifecycle.erase(ref(alone));
    await assert.rejects(lifecycle.read(ref(alone)), { code: "agent.session_unknown" });
    assert.equal(await lifecycle.readOwner!(ref(alone)), undefined);
    await lifecycle.erase(ref(alone));

    // The other project's conversations are untouched. Taking one off its board (remove@1) ends it there and nothing more:
    // what it stored stays under its project, which purges it when the project itself is deleted.
    assert.equal((await lifecycle.read(ref(kept))).view.state, "active");
    await lifecycle.remove(ref(removed));
    assert.deepEqual(await lifecycle.readOwner!(ref(removed)), owner("kept"), "a conversation taken off its board is not purged");
    assert.equal((await lifecycle.read(ref(kept))).view.state, "active");
    await lifecycle.removeProject("kept");
    for (const session of [kept, removed]) assert.equal(await lifecycle.readOwner!(ref(session)), undefined, "its project's deletion takes it along");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

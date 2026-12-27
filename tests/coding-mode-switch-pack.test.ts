import assert from "node:assert/strict";
import test from "node:test";
import { workExecutorRoleOf, type ActionCallContext, type ActionDefinition, type WorkExecutorRole } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

// horizontal/agent-host README「开发要求」: a round's tool pack is registered once per id in the SDK's process-wide catalog, so its id covers
// everything the pack declares. Coding's builder role may change things and suggest, the reader's only reads through the gateway: two
// packs that shared an id refused the second round (SCENARIO_PACK_INVALID).

const roles = Object.fromEntries(codingManifest.actions!.flatMap(row => {
  const role = workExecutorRoleOf(row.action);
  return role ? [[role, row]] : [];
})) as Record<WorkExecutorRole, ActionDefinition>;
type Session = { session_id: string; mode: string | null; runs: AgentRunView[] };

test("a conversation that made changes only looks next in the same Home: the two rounds' gateways do not collide", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, async () => cogniaModelResponse("好的。"));
  const project = f.project.project_id;
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] };
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project }));
  const invoke = <Output>(role: WorkExecutorRole, input: unknown) => client.invoke(owner, roles[role], input) as Promise<Output>;
  const round = async (session_id: string, task: string) => {
    const { run_id } = await invoke<{ run_id: string }>("run.start", { session_id, task });
    let read = await invoke<Session>("session.read", { session_id });
    const current = () => read.runs.find(run => run.ref.run_id === run_id);
    const settled = ["completed", "failed", "cancelled", "stopped", "reconcile-required", "awaiting-review", "awaiting-input"];
    for (const end = Date.now() + 20_000; !settled.includes(current()?.phase ?? ""); read = await invoke<Session>("session.read", { session_id })) {
      assert.ok(Date.now() < end, `the round ends: ${current()?.phase}`); await new Promise(resolve => setTimeout(resolve, 50));
    }
    return current()!;
  };

  const { session_id } = await invoke<{ session_id: string }>("session.open", { title: "先改再看" });
  const executed = await round(session_id, "把登录改到新接口");
  assert.equal(executed.phase, "completed", JSON.stringify({ phase: executed.phase, stop_reason: executed.stop_reason }));
  assert.equal((await invoke<Session>("session.read", { session_id })).mode, "execute");

  await invoke("session.update", { session_id, mode: "discuss" });
  const looked = await round(session_id, "再看看登录的提示");
  assert.equal(looked.phase, "completed", JSON.stringify({ phase: looked.phase, stop_reason: looked.stop_reason }));

  // The case itself: both rounds go through the gateway, and only the one that makes changes is offered changing and suggesting.
  assert.deepEqual([executed.frozen.action_gateway, looked.frozen.action_gateway], [true, true]);
  const offered = f.requests.filter(request => request.tools?.length).map(request => new Set(request.tools!.map(tool => tool.name)));
  assert.equal(offered.length, 2);
  assert.deepEqual(offered.map(names => ["find-capabilities", "read-capability", "change-capability", "suggest-action"].filter(name => names.has(name))),
    [["find-capabilities", "read-capability", "change-capability", "suggest-action"], ["find-capabilities", "read-capability"]]);
  assert.ok(executed.frozen.host_tools.includes("suggest-action"), "the builder may suggest");
  assert.ok(!looked.frozen.host_tools.includes("suggest-action"), "the reader may not");
});

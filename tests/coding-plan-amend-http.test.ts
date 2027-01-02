import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";

test("a step of the conversation is changed and read through the Host's own actions, as the person typed it, and only Coding's scale of points is checked here", async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-plan-amend-")), path = join(root, "board.db"); seedDemoBoard(path);
  const store = new LocalProjectDatabase(path), sessions = codingSessions(root, DEMO_PROJECT_ID);
  for (const session_id of ["app", "fresh"]) await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id, title: session_id, runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "app", "sdk", new Date().toISOString());
  const step: { generation: number; ended?: string; said: string; files: []; commands: object[] } = { generation: 1, ended: "succeeded", said: "已补上。", files: [], commands: [{ command: "npm test", end: 0 }] };
  const changes: unknown[] = [], reads: unknown[] = [], actions = pluginActions(store, DEMO_PROJECT_ID);
  actions.registry.registerProvider({ provider: { provider_id: "fe35184e-25e4-431f-b521-881725439ead", title: "fixture", kind: "system" }, definitions: [agentCollaborationActions.revise, agentCollaborationActions.step], handlers: [
    { ...agentCollaborationActions.revise, handle: async (_caller, input) => {
      if ((input as { change: { kind: string } }).change.kind === "remove") throw new ActionError("agent.board_step_started", "Step is under way", { kind: "conflict", text_key: "workbench.agent-host.error.step-running" });
      changes.push(input); return { node: "user-1", told: true };
    } },
    { ...agentCollaborationActions.step, handle: async (_caller, input) => { reads.push(input); return structuredClone(step); } }] });
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user", escapeHtml: String, translate: (s: string) => s,
    agentHost: { async invoke<O>(definition: { capability_id: string }): Promise<O> { if (definition.capability_id === agentHostCapabilities.readSession.capability_id) return { runs: [] } as O; throw new Error(`Unexpected capability ${definition.capability_id}`); } } });
  const server = createServer((req, res) => { void handleProjectPluginHttp(req, res, new URL(req.url!, "http://localhost"), withFakeAgentHost(host())).catch(error => { res.writeHead(500); res.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const call = async (path: string, change?: unknown, send: object | undefined = change === undefined ? undefined : { change }) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8${path}`, send === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(send) });
    return { status: result.status, body: await result.json() };
  };
  try {
    for (const change of [{ kind: "rename", node: "a" }, { kind: "remove", node: "a", reason: 12 }, { kind: "nudge", node: "a" }, null]) assert.equal((await call("/sessions/app/steps", change)).status, 400, JSON.stringify(change));
    assert.equal((await call("/sessions/app/steps", { kind: "estimate", node: "plan-1.step-3", story_points: 4 })).status, 400, "CHO-29 only the plan's own scale");
    assert.equal((await call("/sessions/fresh/steps", { kind: "add", title: "t" })).status, 400, "a conversation that never ran has no board");
    assert.deepEqual(changes, []);

    const typed = { kind: "add", title: " 补闰年测试，\n覆盖 2024-02-29 🟢" };
    const added = await call("/sessions/app/steps", typed);
    assert.deepEqual([added.status, added.body], [200, { node: "user-1", told: true }]);
    await call("/sessions/app/steps", { kind: "estimate", node: "plan-1.step-3", story_points: null });
    assert.deepEqual(changes, [{ runtime_id: "prologue", session_id: "sdk", change: typed }, { runtime_id: "prologue", session_id: "sdk", change: { kind: "estimate", node: "plan-1.step-3", story_points: null } }]);
    // The page tells a step that has begun by this code, and offers a new one in its place.
    const begun = await call("/sessions/app/steps", { kind: "remove", node: "a" });
    assert.deepEqual([begun.status, begun.body.code], [409, "agent.board_step_started"]);

    assert.deepEqual((await call("/sessions/app/steps?step=plan-1.step-1")).body, step);
    assert.deepEqual(reads, [{ runtime_id: "prologue", session_id: "sdk", node: "plan-1.step-1" }]);
    assert.equal((await call("/sessions/app/steps")).status, 400);

    // 115-7: what the person makes of any step of the board is kept beside what was done, for as long as that is the last time it was done.
    const at = "/sessions/app/steps/plan-1.step-1/verdict", judge = (action: string, more: object = {}) => call(at, undefined, { action, generation: 1, ...more }), read = async (task = "plan-1.step-1") => (await call("/sessions/app/steps?step=" + task)).body.verdict;
    const accepted = (await judge("accepted", { notes: " 看过了 " })).body.verdict;
    assert.deepEqual([accepted.status, accepted.notes, accepted.task, accepted.generation, accepted.actor], ["accepted", "看过了", "plan-1.step-1", 1, "web-user"]);
    assert.deepEqual(await read(), accepted);
    assert.equal((await judge("accepted", { generation: 2 })).status, 400, "it was done again since");
    assert.equal((await judge("maybe")).status, 400);
    assert.deepEqual((await judge("needs-work", { notes: "还差闰年" })).body.verdict.status, "needs-work");
    assert.deepEqual([(await judge("none")).body, await read()], [{ verdict: null }, undefined], "taken back");
    await judge("accepted");
    step.generation = 2;
    assert.equal(await read(), undefined, "done again, the step waits for another");
    assert.equal(await read("plan-1.rerun--step-1--1"), undefined, "and so does the step that stands for it now");
    step.ended = "failed";
    assert.deepEqual([(await judge("accepted", { generation: 2 })).status, (await judge("needs-work", { generation: 2 })).status], [400, 200], "what failed is not accepted");
    delete step.ended;
    assert.equal((await judge("needs-work", { generation: 2 })).status, 400, "nothing was done yet");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});

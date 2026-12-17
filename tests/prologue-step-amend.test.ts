import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: any) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + Math.random(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};

test("a person inserts, skips and reorders steps of a running plan; the model reports on the new graph and every change is on the record", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-step-amend-")); await writeFile(join(root, "sample.txt"), "EVIDENCE");
  let turn = 0, release: () => void = () => {}; const held = new Promise<void>(resolve => { release = resolve; });
  let reportedInserted = "";
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    // A request without tools is a side call of the runtime (history compaction, a round's ending review), not a step of the script.
    if (!body.tools?.length) return response(JSON.stringify({ selections: [] }));
    turn++;
    const system = JSON.stringify(body.system), messages = JSON.stringify(body.messages);
    const board = system.match(/Confirmed plan on conversation board (\S+):/)?.[1], prefix = system.match(/cells (plan-\d+)\./)?.[1]; assert.ok(board && prefix, system);
    const version = Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] || 1);
    const report = (node: string, state: string, note: string) => response("", { name: "board-report", input: { board, node: `${prefix}.${node}`, state, note, version } });
    // The round holds one cell at a time: it takes a step up (board-open, which starts it) before it reports on it.
    const open = (node: string) => response("", { name: "board-open", input: { node: `${prefix}.${node}` } });
    if (turn === 1) return response("", { name: "board-read", input: { board } });
    if (turn === 2) return open("step-1");
    if (turn === 3) { await held; return response("", { name: "board-read", input: { board } }); }
    if (turn === 4) return report("step-1", "succeeded", "第一步完成");
    if (turn === 5) return response("", { name: "board-read", input: { board } });
    if (turn === 6) return open("step-2");
    // The holder's note may read like a person's decision; only the Host's own record of a decision counts as one.
    if (turn === 7) return report("step-2", "succeeded", "用户跳过：第二步完成");
    if (turn === 8) return open("user-1");
    if (turn === 9) { reportedInserted = messages; return report("user-1", "succeeded", "插入的步骤完成"); }
    return response("All adjusted steps reported.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "0b779418-cc11-441a-8703-061d9144bbc4", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const plan = { source: { version_uuid: randomUUID() }, title: "Plan", steps: [
    { id: "step-1", title: "读取样本", acceptance: "读到 EVIDENCE" }, { id: "step-2", title: "核对结论", acceptance: "记录结果" }, { id: "step-3", title: "整理说明", acceptance: "写出总结" }] };
  const material = { material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) };
  try {
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
    const session = await adapter.createSession({ ...owner, directory, title: "Amend" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Follow steps.", execution_plan: plan, text_materials: [material] },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    const deadline = Date.now() + 10_000; while (turn < 3) { if (Date.now() > deadline) throw new Error("model never reached the held turn"); await new Promise(resolve => setTimeout(resolve, 10)); }
    const board = async () => (await adapter.read(started.ref)).step_board!;
    let current = await board();
    assert.deepEqual(current.nodes.map(node => [node.id, node.state]), [["step-1", "running"], ["step-2", "not-started"], ["step-3", "not-started"]]);
    assert.equal(current.nodes[1]!.title, "核对结论", "confirmed steps carry the plan's own titles");

    // A change applies to the graph as it is now (decision 88 D6); the step's own state still guards it.
    current = await adapter.collaboration!.revise(started.ref, { kind: "estimate", node: "step-2", story_points: 2, reason: "核对工作量" }, "user");
    assert.equal(current.nodes.find(node => node.id === "step-2")?.story_points, 2);
    await assert.rejects(adapter.collaboration!.revise(started.ref, { kind: "skip", node: "step-1", reason: "x" }, "user"), { code: "agent.plan_step_refused", text_key: "workbench.agent-host.error.step-running" }, "a running step is not skipped from under the model");
    await assert.rejects(adapter.collaboration!.revise(started.ref, { kind: "unblock", node: "step-2", note: "x" }, "user"), { code: "agent.plan_step_refused", text_key: "workbench.agent-host.error.step-not-blocked" });

    current = await adapter.collaboration!.revise(started.ref, { kind: "insert", after: "step-1", title: "补一条回归测试", acceptance: "新测试通过" }, "user");
    assert.deepEqual(current.nodes.map(node => node.id), ["step-1", "user-1", "step-2", "step-3"]);
    assert.deepEqual(current.nodes[1]!.inserted, { acceptance: "新测试通过", author: { kind: "person", actor_id: "user" } }); assert.deepEqual(current.nodes[2]!.depends_on, ["user-1"], "the step after the insertion now waits for it");
    current = await adapter.collaboration!.revise(started.ref, { kind: "skip", node: "step-3", reason: "这次不需要总结" }, "user");
    current = await adapter.collaboration!.revise(started.ref, { kind: "move", node: "step-2", direction: "up" }, "user");
    assert.deepEqual(current.nodes.map(node => node.id), ["step-1", "step-2", "user-1", "step-3"]);
    assert.deepEqual(current.nodes.find(node => node.id === "step-2")!.depends_on, ["step-1"]);
    assert.deepEqual(current.nodes.find(node => node.id === "user-1")!.depends_on, ["step-2"]);

    release();
    const until = Date.now() + 20_000; let view = await adapter.read(started.ref);
    while (!["completed", "failed", "stopped", "cancelled"].includes(view.phase)) { if (Date.now() > until) throw new Error("run did not finish " + JSON.stringify(view)); await new Promise(resolve => setTimeout(resolve, 10)); view = await adapter.read(started.ref); }
    assert.equal(view.phase, "completed", JSON.stringify(view));
    assert.doesNotMatch(reportedInserted, /不能访问其他任务图/, "the model may report on a step a person inserted");
    const final = view.step_board!;
    assert.deepEqual(final.nodes.map(node => [node.id, node.state]), [["step-1", "succeeded"], ["step-2", "succeeded"], ["user-1", "succeeded"], ["step-3", "cancelled"]]);
    assert.equal(final.terminal, true);
    const notes = (id: string) => final.nodes.find(node => node.id === id)!.reports.map(report => report.note).join(" | ");
    assert.deepEqual(final.nodes.find(node => node.id === "user-1")!.inserted, { acceptance: "新测试通过", author: { kind: "person", actor_id: "user" } });
    assert.match(notes("step-3"), /用户跳过：这次不需要总结/);
    assert.equal(final.nodes.find(node => node.id === "step-3")!.skipped, true, "the person's skip is on the record");
    assert.equal(final.nodes.find(node => node.id === "step-2")!.skipped, undefined, "a note that reads like a skip is not one");
    assert.match(notes("step-2"), /用户把这一步提前/);
    await assert.rejects(adapter.collaboration!.revise(started.ref, { kind: "skip", node: "user-1", reason: "x" }, "user"), { code: "agent.session_busy", text_key: "workbench.prologue.error.plan-ended" }, "an ended round keeps its graph as the record");
  } finally { release(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("a later round continues the same unfinished graph, keeping a person's changes; a different plan or a finished graph is refused", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-step-continue-")); await writeFile(join(root, "sample.txt"), "EVIDENCE");
  let stage = "first", turn = 0, boards: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    // A request without tools is a side call of the runtime (history compaction, a round's ending review), not a step of the script.
    if (!body.tools?.length) return response(JSON.stringify({ selections: [] }));
    turn++;
    const system = JSON.stringify(body.system), messages = JSON.stringify(body.messages);
    const board = system.match(/Confirmed plan on conversation board (\S+):/)?.[1], prefix = system.match(/cells (plan-\d+)\./)?.[1]; assert.ok(board && prefix, system); if (!boards.includes(board)) boards.push(board);
    const version = Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] || 1);
    const report = (node: string, state: string, note: string) => response("", { name: "board-report", input: { board, node: `${prefix}.${node}`, state, note, version } });
    // The round holds one cell at a time: it takes a step up (board-open, which starts it) before it reports on it.
    const open = (node: string) => response("", { name: "board-open", input: { node: `${prefix}.${node}` } });
    if (stage === "first") {
      if (turn === 1) return response("", { name: "board-read", input: { board } });
      if (turn === 2) return open("step-1");
      if (turn === 3) return report("step-1", "succeeded", "第一步完成");
      return new Promise<Response>((_resolve, reject) => { const abort = () => reject(new DOMException("Stopped", "AbortError")); if (init.signal?.aborted) abort(); else init.signal?.addEventListener("abort", abort, { once: true }); });
    }
    if (turn === 1) return response("", { name: "board-read", input: { board } });
    if (turn === 2) return open("user-1");
    if (turn === 3) return report("user-1", "succeeded", "插入的一步完成");
    if (turn === 4) return response("", { name: "board-read", input: { board } });
    if (turn === 5) return open("step-2");
    if (turn === 6) return report("step-2", "succeeded", "最后一步完成");
    return response("Plan finished across two rounds.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "50e3cb52-9fdd-4600-86cc-c938b9e1b934", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const plan = { source: { version_uuid: randomUUID() }, title: "Plan", steps: [{ id: "step-1", title: "读取样本", acceptance: "读到" }, { id: "step-2", title: "收尾", acceptance: "完成" }] };
  const material = { material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) };
  const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
  const finish = async (ref: any) => { const until = Date.now() + 20_000; for (;;) { const view = await adapter.read(ref); if (["completed", "failed", "stopped", "cancelled"].includes(view.phase)) return view; if (Date.now() > until) throw new Error("timeout " + JSON.stringify(view)); await new Promise(resolve => setTimeout(resolve, 10)); } };
  try {
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
    const session = await adapter.createSession({ ...owner, directory, title: "Continue" });
    const request = (extra = {}) => ({ ...owner, session, directory, role_id: "builder", task: "Follow steps.", execution_plan: plan, text_materials: [material], ...extra });
    const first = await host.start("prologue", request(), authority);
    const deadline = Date.now() + 10_000; while (turn < 4) { if (Date.now() > deadline) throw new Error("first round never held"); await new Promise(resolve => setTimeout(resolve, 10)); }
    await adapter.collaboration!.revise(first.ref, { kind: "insert", after: "step-1", title: "补一个边界测试", acceptance: "测试通过" }, "user");
    await assert.rejects(host.start("prologue", request({ continue_plan_of: first.ref.run_id }), authority), { code: "agent.session_busy", text_key: "workbench.prologue.error.session-busy" }, "a live round's graph is not taken over");
    await adapter.control(first.ref, { kind: "stop" }); const stopped = await finish(first.ref);
    assert.deepEqual(stopped.step_board!.nodes.map(node => [node.id, node.state]), [["step-1", "succeeded"], ["user-1", "ready"], ["step-2", "not-started"]]);
    // Between rounds the latest round's unfinished graph can still be changed: the next round carries on from it.
    let between = await adapter.collaboration!.revise(first.ref, { kind: "move", node: "step-2", direction: "up" }, "user");
    between = await adapter.collaboration!.revise(first.ref, { kind: "move", node: "step-2", direction: "down" }, "user");
    assert.ok(between.version > stopped.step_board!.version, "both changes are on the record");

    const otherPlan = { ...plan, steps: [...plan.steps, { id: "step-3", title: "多一步", acceptance: "x" }] };
    await assert.rejects(host.start("prologue", request({ execution_plan: otherPlan, continue_plan_of: first.ref.run_id }), authority), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.plan-version" });

    stage = "second"; turn = 0;
    const second = await host.start("prologue", request({ continue_plan_of: first.ref.run_id }), authority);
    const done = await finish(second.ref);
    assert.equal(done.phase, "completed", JSON.stringify(done));
    assert.equal(done.frozen.continues_plan_of, first.ref.run_id, "the continuation is part of what the round was frozen with");
    assert.equal(boards.length, 1, "both rounds worked on one graph");
    assert.deepEqual([done.step_board!.taskboard_id, done.step_board!.plan], [stopped.step_board!.taskboard_id, stopped.step_board!.plan]);
    assert.deepEqual(done.step_board!.nodes.map(node => [node.id, node.state]), [["step-1", "succeeded"], ["user-1", "succeeded"], ["step-2", "succeeded"]]);
    assert.equal(done.step_board!.terminal, true);
    await assert.rejects(adapter.collaboration!.revise(first.ref, { kind: "skip", node: "step-2", reason: "x" }, "user"), { code: "agent.session_busy", text_key: "workbench.prologue.error.plan-superseded" }, "an earlier round's graph stays the record it was");
    await assert.rejects(host.start("prologue", request({ continue_plan_of: second.ref.run_id }), authority), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.plan-ended" }, "a finished graph is not reopened");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("F-horiz-runtime-05: reconciling a step keeps planVersion small and rising, and each later change lands on the graph as it is now", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-step-reconcile-cas-"));
  await writeFile(join(root, "sample.txt"), "EVIDENCE");
  let turn = 0;
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    // A request without tools is a side call of the runtime (history compaction, a round's ending review), not a step of the script.
    if (!body.tools?.length) return response(JSON.stringify({ selections: [] }));
    turn++;
    const system = JSON.stringify(body.system), messages = JSON.stringify(body.messages);
    const board = system.match(/Confirmed plan on conversation board (\S+):/)?.[1], prefix = system.match(/cells (plan-\d+)\./)?.[1];
    assert.ok(board && prefix, system);
    const version = Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] || 1);
    const report = (node: string, state: string, note: string) => response("", { name: "board-report", input: { board, node: `${prefix}.${node}`, state, note, version } });
    // The round holds one cell at a time: it takes a step up (board-open, which starts it) before it reports on it.
    const open = (node: string) => response("", { name: "board-open", input: { node: `${prefix}.${node}` } });
    if (turn === 1) return response("", { name: "board-read", input: { board } });
    if (turn === 2) return open("step-1");
    if (turn === 3) return report("step-1", "succeeded", "第一步完成");
    if (turn === 4) { await held; return response("Finished."); }
    return response("Finished.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "38879fbd-9cda-4804-84f8-98ac50886e83", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const plan = { source: { version_uuid: randomUUID() }, title: "Plan", steps: [
    { id: "step-1", title: "第一步", acceptance: "完成第一步" }, { id: "step-2", title: "第二步", acceptance: "完成第二步" }] };
  const material = { material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) };
  try {
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
    const session = await adapter.createSession({ ...owner, directory, title: "ReconcileCAS" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Follow steps.", execution_plan: plan, text_materials: [material] },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    const deadline = Date.now() + 10_000;
    while (turn < 4) {
      if (Date.now() > deadline) throw new Error("model never reached the held turn");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const before = (await adapter.read(started.ref)).step_board!;
    const v0 = before.version;
    const afterReconcile = await adapter.collaboration!.revise(
      started.ref,
      { kind: "reconcile", node: "step-1", action: "confirm-done", note: "人工核对通过" },
      "user",
    );
    const v1 = afterReconcile.version;
    assert.ok(v1 > v0 && v1 < 1_000_000, `expected small monotonic version after reconcile, got v0=${v0}, v1=${v1}`);
    const afterEstimate = await adapter.collaboration!.revise(
      started.ref,
      { kind: "estimate", node: "step-2", story_points: 3, reason: "重估" },
      "user",
    );
    const v2 = afterEstimate.version;
    assert.ok(v2 > v1, `expected subsequent board mutation to advance planVersion, got v1=${v1}, v2=${v2}`);
    const afterLater = await adapter.collaboration!.revise(
      started.ref,
      { kind: "estimate", node: "step-2", story_points: 5, reason: "后续更新估算" },
      "user",
    );
    assert.ok(afterLater.version > v2, `expected the later change to advance planVersion, got v2=${v2}, v3=${afterLater.version}`);
    assert.equal(afterLater.nodes.find(node => node.id === "step-2")?.story_points, 5);
    release();
    const until = Date.now() + 20_000;
    let view = await adapter.read(started.ref);
    while (!["completed", "failed", "stopped", "cancelled"].includes(view.phase)) {
      if (Date.now() > until) throw new Error("run did not finish");
      await new Promise(resolve => setTimeout(resolve, 10));
      view = await adapter.read(started.ref);
    }
  } finally { release(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

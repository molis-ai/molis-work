import { compactionAnswer } from "./fixtures/compaction.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";
import type { AgentBoardChange, AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Changes a step of the conversation's board and reads the round's plan back. */
const changer = (adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>) => async (run: AgentRunRef, change: AgentBoardChange) => {
  await adapter.collaboration!.revise(run.session_id, change, "user");
  return (await adapter.read(run)).step_board!;
};

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: Record<string, unknown>) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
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
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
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
  const change = changer(adapter);
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const plan = { source: { version_uuid: randomUUID() }, title: "Plan", steps: [
    { id: "step-1", title: "读取样本", acceptance: "读到 EVIDENCE" }, { id: "step-2", title: "核对结论", acceptance: "记录结果" }, { id: "step-3", title: "整理说明", acceptance: "写出总结" }] };
  const material = { material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) };
  try {
    const host = new AgentHost({ prompts: await registeredCodingPrompts(join(root, "home"), owner.plugin_id), permissions: testPermissionService() }); host.register(adapter);
    const session = await adapter.createSession({ ...owner, title: "Amend" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Follow steps.", execution_plan: plan, text_materials: [material] },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    const deadline = Date.now() + 10_000; while (turn < 3) { if (Date.now() > deadline) throw new Error("model never reached the held turn"); await new Promise(resolve => setTimeout(resolve, 10)); }
    const board = async () => (await adapter.read(started.ref)).step_board!;
    let current = await board();
    assert.deepEqual(current.nodes.map(node => [node.id, node.state]), [["step-1", "running"], ["step-2", "not-started"], ["step-3", "not-started"]]);
    assert.equal(current.nodes[1]!.title, "核对结论", "confirmed steps carry the plan's own titles");

    // A change applies to the graph as it is now (decision 88 D6); the step's own state still guards it.
    current = await change(started.ref, { kind: "estimate", node: "plan-1.step-2", story_points: 2, reason: "核对工作量" });
    assert.equal(current.nodes.find(node => node.id === "step-2")?.story_points, 2);
    await assert.rejects(change(started.ref, { kind: "skip", node: "plan-1.step-1", reason: "x" }), { code: "agent.board_step_started", text_key: "workbench.agent-host.error.step-running" }, "a running step is not skipped from under the model");
    await assert.rejects(change(started.ref, { kind: "unblock", node: "plan-1.step-2", note: "x" }), { code: "agent.plan_step_refused", text_key: "workbench.agent-host.error.step-not-blocked" });

    current = await change(started.ref, { kind: "add", title: "补一条回归测试" });
    assert.deepEqual(current.nodes.map(node => node.id), ["step-1", "step-2", "step-3", "user-1"]);
    assert.deepEqual(current.nodes[3]!.inserted, { author: { kind: "person", actor_id: "user" } }); assert.deepEqual(current.nodes[3]!.depends_on, ["step-3"], "it waits for the last thing there was to do");
    current = await change(started.ref, { kind: "skip", node: "plan-1.step-3", reason: "这次不需要总结" });
    current = await change(started.ref, { kind: "order", node: "plan-1.user-1", after: "plan-1.step-2" });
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
    assert.deepEqual(final.nodes.find(node => node.id === "user-1")!.inserted, { author: { kind: "person", actor_id: "user" } });
    assert.match(notes("step-3"), /User skipped: 这次不需要总结/);
    assert.equal(final.nodes.find(node => node.id === "step-3")!.skipped, true, "the person's skip is on the record");
    assert.equal(final.nodes.find(node => node.id === "step-2")!.skipped, undefined, "a note that reads like a skip is not one");
    assert.match(notes("user-1"), /this step comes after "核对结论"/);
    await assert.rejects(change(started.ref, { kind: "skip", node: "plan-1.user-1", reason: "x" }), { code: "agent.board_step_started", text_key: "workbench.agent-host.error.step-ended" }, "a finished step stays the record it was");
  } finally { release(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("a later round continues the same unfinished graph, keeping a person's changes; a different plan or a finished graph is refused", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-step-continue-")); await writeFile(join(root, "sample.txt"), "EVIDENCE");
  let stage = "first", turn = 0, boards: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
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
  const change = changer(adapter);
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const plan = { source: { version_uuid: randomUUID() }, title: "Plan", steps: [{ id: "step-1", title: "读取样本", acceptance: "读到" }, { id: "step-2", title: "收尾", acceptance: "完成" }] };
  const material = { material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) };
  const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
  const finish = async (ref: AgentRunRef) => { const until = Date.now() + 20_000; for (;;) { const view = await adapter.read(ref); if (["completed", "failed", "stopped", "cancelled"].includes(view.phase)) return view; if (Date.now() > until) throw new Error("timeout " + JSON.stringify(view)); await new Promise(resolve => setTimeout(resolve, 10)); } };
  try {
    const host = new AgentHost({ prompts: await registeredCodingPrompts(join(root, "home"), owner.plugin_id), permissions: testPermissionService() }); host.register(adapter);
    const session = await adapter.createSession({ ...owner, title: "Continue" });
    const request = (extra = {}) => ({ ...owner, session, directory, role_id: "builder", task: "Follow steps.", execution_plan: plan, text_materials: [material], ...extra });
    const first = await host.start("prologue", request(), authority);
    const deadline = Date.now() + 10_000; while (turn < 4) { if (Date.now() > deadline) throw new Error("first round never held"); await new Promise(resolve => setTimeout(resolve, 10)); }
    await change(first.ref, { kind: "add", title: "补一个边界测试" });
    await assert.rejects(host.start("prologue", request({ continue_plan_of: first.ref.run_id }), authority), { code: "agent.session_busy", text_key: "workbench.prologue.error.session-busy" }, "a live round's graph is not taken over");
    await adapter.control(first.ref, { kind: "stop" }); const stopped = await finish(first.ref);
    assert.deepEqual(stopped.step_board!.nodes.map(node => [node.id, node.state]), [["step-1", "succeeded"], ["step-2", "ready"], ["user-1", "not-started"]]);
    // Between rounds the latest round's unfinished graph can still be changed: the next round carries on from it.
    let between = await change(first.ref, { kind: "order", node: "plan-1.user-1", after: "plan-1.step-2" });
    between = await change(first.ref, { kind: "order", node: "plan-1.step-2", after: "plan-1.user-1" });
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
    await assert.rejects(change(first.ref, { kind: "skip", node: "plan-1.step-2", reason: "x" }), { code: "agent.board_step_started", text_key: "workbench.agent-host.error.step-ended" }, "a finished step stays the record it was");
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
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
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
  const change = changer(adapter);
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const plan = { source: { version_uuid: randomUUID() }, title: "Plan", steps: [
    { id: "step-1", title: "第一步", acceptance: "完成第一步" }, { id: "step-2", title: "第二步", acceptance: "完成第二步" }] };
  const material = { material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) };
  try {
    const host = new AgentHost({ prompts: await registeredCodingPrompts(join(root, "home"), owner.plugin_id), permissions: testPermissionService() }); host.register(adapter);
    const session = await adapter.createSession({ ...owner, title: "ReconcileCAS" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Follow steps.", execution_plan: plan, text_materials: [material] },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    const deadline = Date.now() + 10_000;
    while (turn < 4) {
      if (Date.now() > deadline) throw new Error("model never reached the held turn");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const before = (await adapter.read(started.ref)).step_board!;
    const v0 = before.version;
    const afterReconcile = await change(started.ref, { kind: "reconcile", node: "plan-1.step-1", action: "confirm-done", note: "人工核对通过" });
    const v1 = afterReconcile.version;
    assert.ok(v1 > v0 && v1 < 1_000_000, `expected small monotonic version after reconcile, got v0=${v0}, v1=${v1}`);
    const afterEstimate = await change(started.ref, { kind: "estimate", node: "plan-1.step-2", story_points: 3, reason: "重估" });
    const v2 = afterEstimate.version;
    assert.ok(v2 > v1, `expected subsequent board mutation to advance planVersion, got v1=${v1}, v2=${v2}`);
    const afterLater = await change(started.ref, { kind: "estimate", node: "plan-1.step-2", story_points: 5, reason: "后续更新估算" });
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

type ClaimBlock = { text?: string; content?: unknown };
type ClaimMessage = { role?: string; content?: string | ClaimBlock[] };
type ClaimBody = { system?: unknown; messages: ClaimMessage[] };
const claimBodyOf = (init: RequestInit): ClaimBody => JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as ClaimBody;
const claimOpening = (message: ClaimMessage) => typeof message.content === "string" ? message.content : (message.content ?? []).map(block => block.text ?? block.content ?? "").join("");
const claimVersionIn = (messages: string) => Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
const claimPlaceIn = (system: string) => ({ board: system.match(/Confirmed plan on conversation board (\S+):/)![1]!, prefix: system.match(/cells (plan-\d+)\./)![1]! });
const claimEsc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const claimPlan = { source: { version_uuid: "80a5d96e-9e54-5628-b352-96209ebc51eb" }, title: "三步", steps: [
  { id: "step-1", title: "改 a.ts", acceptance: "a 的测试通过" },
  { id: "step-2", title: "改 b.ts", acceptance: "b 的测试通过", depends_on: [] },
  { id: "step-3", title: "合起来跑全部测试", acceptance: "npm test 全过", depends_on: ["step-1", "step-2"] },
] };
const claimMaterial = { material_id: "plan", source_version_uuid: claimPlan.source.version_uuid, title: claimPlan.title, text: JSON.stringify(claimPlan) };
const claimOwner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };

async function claimsBench(t: { mock: { method: Function }; after(fn: () => unknown): void }, script: (side: "parent" | "child", body: ClaimBody, turn: number) => Promise<Response> | Response) {
  const root = await mkdtemp(join(tmpdir(), "molis-step-claims-")), main = join(root, "main");
  await mkdir(main); await writeFile(join(main, "b.ts"), "export const b = 1;\n");
  const turns = { parent: 0, child: 0 };
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = claimBodyOf(init), child = body.messages.some(message => message.role === "user" && claimOpening(message).startsWith("CHILD_TWO"));
    const side = child ? "child" : "parent";
    return script(side, body, ++turns[side]);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "67e2b822-c330-453f-a03e-2d9b83a1a342", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const prompts = await registeredCodingPrompts(root, claimOwner.plugin_id);
  const host = new AgentHost({ prompts, reviews: queue }); host.register(adapter);
  const directory = { canonical_path: main, realpath_verified: true };
  const session = await adapter.createSession({ ...claimOwner, title: "Claims" });
  const start = () => host.start("prologue", { ...claimOwner, session, directory, role_id: "builder", task: "按计划执行。", execution_plan: claimPlan, text_materials: [claimMaterial] } as never,
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [main] });
  const settle = async (ref: AgentRunRef, notice?: () => void): Promise<AgentRunView> => {
    const decided = new Set<string>();
    for (const deadline = Date.now() + 40_000; ;) {
      const view = await adapter.read(ref);
      if (view.turns.some(turn => turn.kind === "notice" && turn.steer)) notice?.();
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return view;
      if (Date.now() > deadline) throw new Error("timed out: " + JSON.stringify({ phase: view.phase, turns }));
      for (const review of queue.list("b", "pending")) if (!decided.has(review.review_id)) { decided.add(review.review_id); await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }); }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  const startPlain = (task: string) => host.start("prologue", { ...claimOwner, session, directory, role_id: "builder", task } as never,
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [main] });
  return { adapter, start, startPlain, settle, turns, prompts, close: async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); } };
}

test("a coordinator hands a step to a subtask: only the subtask reports on it, the coordinator hears its progress, and an unfinished step comes back", { timeout: 60_000 }, async t => {
  const updated = Promise.withResolvers<void>();
  let release!: () => void; const parentDone = new Promise<void>(resolve => { release = resolve; });
  let board = "", prefix = "", system = "", opening = "", refused = "", busy = "", delta = "", subagent = "", childSaw = "";
  const b = await claimsBench(t, async (side, body, turn) => {
    const messages = JSON.stringify(body.messages);
    const report = (step: string, state: string, note: string) => response("", { name: "board-report", input: { board, node: `${prefix}.${step}`, state, note, version: claimVersionIn(messages) } });
    if (side === "child") {
      if (turn === 1) { await parentDone; return response("", { name: "board-read", input: { board } }); }
      if (turn === 2) {
        assert.match(messages, new RegExp(`${claimEsc(prefix)}\\.step-2 \\[running\\] — 改 b\\.ts — owner you \\(this session\\)`));
        assert.match(messages, new RegExp(`${claimEsc(prefix)}\\.step-3 \\[not-started\\] — 合起来跑全部测试 — owner the session that dispatched you`));
        return report("step-2", "running", "开始改 b");
      }
      childSaw = messages; return response("b 只改了一半，轮次用完。");
    }
    if (turn === 1) {
      system = JSON.stringify(body.system); opening = messages; ({ board, prefix } = claimPlaceIn(system));
      return response("", { name: "dispatch-subagent", input: { instruction: "CHILD_TWO 改 b.ts，完成条件：b 的测试通过。", tools: ["read", "search"],
        idempotencyKey: "two", background: true, node: `${prefix}.step-2` } });
    }
    const open = (step: string) => response("", { name: "board-open", input: { node: `${prefix}.${step}` } });
    if (turn === 2) { subagent = messages.match(/sub-[a-z0-9-]+/)![0]; return response("", { name: "board-read", input: { board } }); }
    if (turn === 3) return report("step-2", "running", "我自己来做 b");
    if (turn === 4) { refused = messages; return open("step-1"); }
    if (turn === 5) { busy = messages; release(); return response("", { name: "await-subagents", input: { refs: [subagent], mode: "all", timeoutMs: 10_000 } }); }
    if (turn === 6) { await updated.promise; return response("", { name: "board-read", input: { board } }); }
    if (turn === 7) { delta = messages; return open("step-1"); }
    if (turn === 8) return report("step-1", "succeeded", "a 的测试通过");
    if (turn === 9) return open("step-2");
    if (turn === 10) return response("", { name: "board-report", input: { board, node: `${prefix}.step-2`, note: "子任务交回，接着改 b", version: claimVersionIn(messages) } });
    if (turn === 11) return report("step-2", "succeeded", "b 的测试通过");
    if (turn === 12) return open("step-3");
    if (turn === 13) return report("step-3", "succeeded", "npm test 全过");
    return response("全部完成。");
  });
  try {
    const started = await b.start();
    const done = await b.settle(started.ref, updated.resolve);
    assert.equal(done.phase, "completed", JSON.stringify({ phase: done.phase, reason: done.stop_reason, turns: b.turns }));
    assert.match(opening, /Plan board snapshot \(version \d+/);
    assert.match(opening, new RegExp(`${claimEsc(prefix)}\\.step-2.*改 b\\.ts.*\\[ready\\], owner: this session`));
    assert.doesNotMatch(system, /Plan board snapshot \(version/);
    assert.match(opening, /supersedes earlier messages/);
    assert.match(refused, /TASKBOARD_NOT_BOUND: Reporting progress needs a step this run holds/);
    assert.match(busy, /TASKBOARD_CONFLICT: A subagent you dispatched is still running/);
    assert.match(delta, /Plan board updated \(version \d+/);
    assert.match(delta, new RegExp(`${claimEsc(prefix)}\\.step-2.*改 b\\.ts.*owner:`));
    const updates = b.prompts.uses("system:agent-host/plan.update");
    assert.equal(updates.length, 1);
    assert.equal(updates[0]!.call_id, b.prompts.uses("system:agent-host/plan.snapshot")[0]!.call_id);
    const nodes = done.step_board!.nodes;
    assert.deepEqual(nodes.map(node => [node.id, node.state, node.owner?.kind]), [["step-1", "succeeded", "session"], ["step-2", "succeeded", "session"], ["step-3", "succeeded", "session"]]);
    const two = nodes.find(node => node.id === "step-2")!;
    assert.match(childSaw, new RegExp(`board at version \\d+; ${claimEsc(prefix)}\\.step-2 is running`), childSaw);
    assert.deepEqual(two.reports.map(entry => [entry.by, entry.note]), [
      [{ kind: "handover", label: "Reassigned" }, "This session → Task \"two\" (handed off to delegated task)"],
      [{ kind: "subtask", label: "Task \"two\"", title: "two" }, "开始改 b"],
      [{ kind: "handover", label: "Reassigned" }, "Task \"two\" → This session (returned unfinished when delegated task ended)"],
      [{ kind: "session", label: "This session" }, "子任务交回，接着改 b"],
      [{ kind: "session", label: "This session" }, "b 的测试通过"],
    ]);
    assert.ok(two.reports.filter(entry => entry.handover).length === 2);
  } finally { updated.resolve(); release(); await b.close(); }
});

test("a person takes a step on, records its result, adds a step for themselves and hands one back", { timeout: 60_000 }, async t => {
  let board = "", prefix = "", later = "";
  const b = await claimsBench(t, (_side, body, turn) => {
    const messages = JSON.stringify(body.messages);
    if (messages.includes("介绍一下目录")) return response("项目代码在根目录。");
    if (messages.includes("现在每一步谁在负责")) { later ||= messages; return response("step-1 用户已完成，step-2 在本会话，插入的一步由用户处理。"); }
    if (turn === 1) { ({ board, prefix } = claimPlaceIn(JSON.stringify(body.system))); return response("", { name: "board-read", input: { board } }); }
    return response(messages.includes("board at version") ? "先停在这里，等用户安排。" : "…");
  });
  try {
    const started = await b.start();
    const done = await b.settle(started.ref);
    assert.deepEqual([done.phase, done.stop_category], ["failed", "no-progress"]);
    let view = done.step_board!;
    const amend = async (change: AgentBoardChange) => {
      const { node } = await b.adapter.collaboration!.revise(started.ref.session_id, change, "user");
      view = (await b.adapter.read(started.ref)).step_board!;
      return node;
    };
    await assert.rejects(amend({ kind: "resolve", node: "plan-1.step-1", state: "succeeded", note: "做完了" }), { code: "agent.plan_step_refused", text_key: "workbench.agent-host.error.step-claim" });
    await amend({ kind: "assign", node: "plan-1.step-1", to: "me" });
    assert.deepEqual(view.nodes.find(node => node.id === "step-1")!.owner, { kind: "person", label: "User", actor_id: "user" });
    await assert.rejects(amend({ kind: "assign", node: "plan-1.step-1", to: "me" }), { code: "agent.plan_step_refused", text_key: "workbench.agent-host.error.step-mine" });
    await amend({ kind: "resolve", node: "plan-1.step-1", state: "succeeded", note: "手动改了 a 并跑过测试" });
    const one = view.nodes.find(node => node.id === "step-1")!;
    assert.equal(one.state, "succeeded");
    assert.deepEqual(one.reports.slice(-2).map(entry => [entry.by, entry.note]), [[{ kind: "person", label: "User" }, "User started handling"], [{ kind: "person", label: "User" }, "User completed this step: 手动改了 a 并跑过测试"]]);
    const own = await amend({ kind: "add", title: "手工核对页面" });
    await amend({ kind: "assign", node: own, to: "me" });
    const added = view.nodes.find(node => node.inserted)!;
    assert.equal(added.owner?.kind, "person");
    assert.deepEqual(added.inserted, { author: { kind: "person", actor_id: "user" } });
    await amend({ kind: "assign", node: own, to: "session" });
    const handedBack = view.nodes.find(node => node.id === added.id)!;
    assert.equal(handedBack.owner?.kind, "session");
    assert.deepEqual(handedBack.inserted, added.inserted);
    await amend({ kind: "assign", node: own, to: "me" });
    await amend({ kind: "assign", node: "plan-1.step-2", to: "me" });
    await amend({ kind: "assign", node: "plan-1.step-2", to: "session" });
    const two = view.nodes.find(node => node.id === "step-2")!;
    assert.equal(two.owner?.kind, "session");
    assert.deepEqual(two.reports.map(entry => entry.note), ["This session → User (User reassigned this step to themselves)", "User → This session (User returned this step to this session)"]);
    assert.deepEqual((await b.adapter.readSessionStatus!(started.ref as never)).status.steps, { mine: 1, subtasks: 0, unowned: 0 });
    const asked = await b.startPlain("现在每一步谁在负责？");
    assert.equal((await b.settle(asked.ref)).phase, "completed");
    assert.match(later, /This conversation has an unfinished plan/);
    assert.match(later, new RegExp(`${claimEsc(prefix)}\\.step-1.*改 a\\.ts.*\\[succeeded\\], owner: user`));
    assert.match(later, new RegExp(`${claimEsc(prefix)}\\.step-2.*改 b\\.ts.*\\[ready\\], owner: this session`));
    assert.match(later, new RegExp(`${claimEsc(prefix)}\\.user-1.*手工核对页面.*owner: user`));
    await amend({ kind: "assign", node: "plan-1.step-2", to: "me" });
    assert.equal(view.nodes.find(node => node.id === "step-2")!.owner?.kind, "person");
    await amend({ kind: "resolve", node: "plan-1.step-2", state: "failed", note: "b 暂时改不了" });
    await amend({ kind: "skip", node: "plan-1.step-2", reason: "先测其余部分" });
    await amend({ kind: "assign", node: "plan-1.step-3", to: "me" });
    await amend({ kind: "resolve", node: "plan-1.step-3", state: "succeeded" });
    await amend({ kind: "resolve", node: own, state: "succeeded" });
    const skipped = view.nodes.find(node => node.id === "step-2")!;
    assert.deepEqual([skipped.state, skipped.skipped, view.terminal], ["failed", true, true]);
    const unfinished = () => b.prompts.uses("system:agent-host/plan.unfinished").length;
    assert.equal(unfinished(), 1);
    assert.equal((await b.settle((await b.startPlain("介绍一下目录")).ref)).phase, "completed");
    assert.equal(unfinished(), 1, "the next question must not reopen a plan the person already finished");
  } finally { await b.close(); }
});

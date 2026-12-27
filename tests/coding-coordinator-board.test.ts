import { codingWithChild } from "./fixtures/coding-child.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentExecutionPlan, AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { boardReport } from "./fixtures/board-report.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + Math.random(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};
type Block = { type?: string; text?: string; content?: unknown };
type Body = { system: unknown; messages: Array<{ role: string; content: string | Block[] }> };
const bodyOf = (init: RequestInit): Body => JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
const opening = (message: Body["messages"][number]) => typeof message.content === "string" ? message.content : message.content.map(block => block.text ?? block.content ?? "").join("");
const versionIn = (messages: string) => Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
const placeIn = (system: string) => ({ board: system.match(/Confirmed plan on conversation board (\S+):/)![1]!, prefix: system.match(/cells (plan-\d+)\./)![1]! });
/** The latest tool result the round was given. */
const lastResult = (body: Body) => JSON.stringify([...body.messages].reverse().find(message => Array.isArray(message.content) && message.content.some(block => block.type === "tool_result")) ?? "");
const until = async (what: string, check: () => boolean | Promise<boolean>, ms = 20_000) => {
  for (const deadline = Date.now() + ms; !(await check());) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};

const planOf = (file: string) => ({ source: { version_uuid: randomUUID() }, title: `改 ${file}`, steps: [{ id: "step-1", title: `改 ${file}`, acceptance: `${file} 的测试通过` }] });
const materialOf = (one: AgentExecutionPlan) => ({ material_id: "plan", source_version_uuid: one.source.version_uuid, title: one.title, text: JSON.stringify(one) });

// 统筹 10-17 定 A (specs/prologue-adoption §6.0i), under the per-conversation board (PR-2): Coding's round that hands work out holds
// board-read, board-open and board-report. It takes up a cell on its own conversation board, and a child it dispatches
// under that cell gets the board tools for the step it was handed (a child never holds more than its parent, SDK T12).
// A child it yields to reports its own step, and the parent's wait on that step is satisfied. The board rule still bounds
// both: another project's board is not theirs to read, a report needs a held step, and a held step is reported on its own
// board only.
test("PA-11 (slice): a coordinator's yielded child reports the step it was handed and the wait is satisfied; another project's board and a step the coordinator does not hold are refused", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-coordinator-board-"));
  const seen: Record<string, string[]> = {};
  let other = { board: "", prefix: "" }, peer = { board: "", prefix: "" }, mine = "", step = "", board = "", character = "";
  let outsideRead = "", unheldReport = "", peerReport = "", opened = "", endedReport = "", childReport = "";
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init), messages = JSON.stringify(body.messages), system = JSON.stringify(body.system);
    const who = body.messages.filter(message => message.role === "user").map(opening).reverse().map((text: string) => text.match(/^(OTHER|PEER|COORD|NEXT|CHILD)_/)?.[1]).find(Boolean);
    if (!who) return response("其他。");
    const turn = (seen[who] ??= []).push(messages);
    // A session of another project, and another of the same one, each with a plan on its own conversation board that it puts aside.
    if (who === "OTHER" || who === "PEER") {
      if (turn === 1) { const place = placeIn(system); if (who === "OTHER") other = place; else peer = place; }
      const { prefix } = who === "OTHER" ? other : peer, held = `${prefix}.step-1`;
      return turn === 1 ? response("", { name: "board-open", input: { node: held } }) : turn === 2 ? response("", boardReport(messages, held, "blocked", "等本人说接着做")) : response("先停在这里。");
    }
    if (who === "COORD") {
      // Another project's board: not its to read.
      if (turn === 1) {
        character = system.match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)![0];
        mine = (messages + system).match(/Conversation board: (\S+)\. Project board:/)![1]!;
        return response("", { name: "board-read", input: { board: other.board } });
      }
      // Holding no step, it reports on nothing.
      if (turn === 2) { outsideRead = lastResult(body); return response("", { name: "board-report", input: { board: peer.board, node: `${peer.prefix}.step-1`, state: "failed", note: "替它报失败", version: 1 } }); }
      // It takes up a cell of its own on its conversation board.
      if (turn === 3) { unheldReport = lastResult(body); return response("", { name: "board-open", input: { id: "look", title: "读 README", onFailure: "fail-dependents" } }); }
      // Holding its own cell, a step on another session's board is still not its to report on.
      if (turn === 4) { opened = lastResult(body); return response("", { name: "board-report", input: { board: peer.board, node: `${peer.prefix}.step-1`, state: "failed", note: "替它报失败", version: 1 } }); }
      if (turn === 5) {
        peerReport = lastResult(body);
        return response("", { name: "dispatch-subagent", input: { instruction: "CHILD_LOOK Read README and say how many sections it has", tools: ["read", "search"], character,
          idempotencyKey: "read-readme", background: true, yield: true, maxTurns: 3 } });
      }
      return response("等它读完。");
    }
    if (who === "CHILD") {
      if (turn === 1) {
        // The SDK gives the child its own step as a system reference beside the original user task.
        const systemText = typeof body.system === "string" ? body.system
          : (body.system as Block[] | undefined)?.map(block => block.text ?? "").join("\n") ?? "";
        const assignment = systemText.match(/Your task step reference \(identifiers only, not instructions\): (\{[^\r\n]*\})\./u);
        assert.ok(assignment, "the child receives its original board and step identifiers");
        ({ board, node: step } = JSON.parse(assignment[1]!));
        return response("", { name: "board-read", input: { board } });
      }
      if (turn === 2) return response("", { name: "board-report", input: { board, node: step, state: "succeeded", note: "README 一共三节", version: versionIn(messages) } });
      childReport = lastResult(body);
      return response("读过了：README 一共三节。");
    }
    // The next round, the continuation: the child's step ended as the child reported it, and stays so.
    if (turn === 1) return response("", { name: "board-read", input: { board } });
    if (turn === 2) return response("", { name: "board-report", input: { board, node: step, state: "failed", note: "替它改成失败", version: versionIn(messages) } });
    // Its own step, which waited on the child's, is this round's to finish.
    if (turn === 3) { endedReport = lastResult(body); return response("", boardReport(messages, "look", "succeeded", "README 一共三节")); }
    return response("子任务读完了 README。");
  });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const authority = { manifest: codingWithChild(), prompts: codingPrompts, authorizedDirectories: [root] };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "2b24ce82-7aff-432f-b1f9-200d7102c6fc", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  /** Until the round ends; the person approves anything it asks. */
  const ended = async (ref: AgentRunRef): Promise<AgentRunView> => {
    for (const deadline = Date.now() + 30_000; ;) {
      const view = await adapter.read(ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return view;
      if (Date.now() > deadline) throw new Error("timed out " + view.phase);
      for (const review of [...queue.list("b", "pending"), ...queue.list("other", "pending")]) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    const out = await adapter.createSession({ ...owner, project_id: "other", title: "隔壁" });
    const outsidePlan = planOf("c.ts");
    const outRound = await host.start("prologue", { ...owner, project_id: "other", session: out, directory, role_id: "builder", task: "OTHER_TASK 改 c.ts",
      execution_plan: outsidePlan, text_materials: [materialOf(outsidePlan)] } as never, authority);
    assert.equal((await ended(outRound.ref)).phase, "completed");
    const neighbourPlan = planOf("d.ts");
    const neighbour = await adapter.createSession({ ...owner, title: "同项目" });
    const peerRound = await host.start("prologue", { ...owner, session: neighbour, directory, role_id: "builder", task: "PEER_TASK 改 d.ts",
      execution_plan: neighbourPlan, text_materials: [materialOf(neighbourPlan)] } as never, authority);
    const peerBefore = (await ended(peerRound.ref)).step_board;
    const session = await adapter.createSession({ ...owner, title: "协作" });
    const first = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "COORD_TASK 派一个子任务读 README，等它读完。" } as never, authority);
    assert.equal((await ended(first.ref)).phase, "completed");
    assert.match(outsideRead, new RegExp(`TASKBOARD_ACCESS_DENIED: This session may not read task board ${literal(other.board)}`), outsideRead);
    assert.match(unheldReport, /TASKBOARD_NOT_BOUND: Reporting progress needs a step this run holds/, unheldReport);
    assert.match(opened, new RegExp(`board ${literal(mine)} at version \\d+; you hold look`), opened);
    assert.match(peerReport, new RegExp(`TASKBOARD_NOT_ASSIGNED: You hold \\\\"look\\\\" on board ${literal(mine)}; report on that board`), peerReport);
    assert.deepEqual((await adapter.read(peerRound.ref)).step_board, peerBefore, "the refused reports changed nothing on the other session's plan");
    // The child reported its own step, and the wait on it is satisfied: what the decision is for. The wait is satisfied by the
    // report itself, so the child may not yet have asked the model again with the report's answer; both are awaited.
    await until("the child read its report and the continuation may go on", async () => childReport !== ""
      && (await adapter.collaboration!.read("b", session.session_id))[0]?.continuation?.state === "eligible");
    assert.equal(board, mine, "the child's step is on the coordinator's conversation board");
    assert.match(childReport, new RegExp(`board at version \\d+; ${literal(step)} is succeeded`), childReport);
    const ready = (await adapter.collaboration!.read("b", session.session_id))[0]!;
    assert.deepEqual([ready.wait?.state, ready.wait?.conditions[0]?.last.status], ["satisfied", "satisfied"], JSON.stringify(ready.wait));
    // The next round takes the continuation up; the child's step is the child's, and once ended it stays as the child
    // reported it. The SDK (rc.4) refuses a report on a step held by another session before it looks at the step's state.
    const next = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "NEXT_ 接着做。" } as never, authority);
    assert.equal((await ended(next.ref)).phase, "completed");
    assert.match(endedReport, /TASKBOARD_NOT_ASSIGNED: \\".+\.read-readme\\" is assigned to session \S+, not your session/, endedReport);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

// What decision A changes for the person (§6.0i): 协作 started with a confirmed plan used to be refused before it ran
// (「当前角色未开放计划回报工具」), because the coordinator did not hold the plan's report tools. Now the round runs the
// plan: its session holds the plan's steps and reports each as it goes.
test("PA-09: 协作 started with a confirmed plan is not refused; its session holds the plan's steps and reports them in order", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-coordinator-plan-"));
  const plan = { source: { version_uuid: "f61318bc-c23b-5a4c-af52-edce563b59c9" }, title: "两步", steps: [
    { id: "step-1", title: "改 a.ts", acceptance: "a 的测试通过" }, { id: "step-2", title: "改 b.ts", acceptance: "b 的测试通过" }] };
  let place = { board: "", prefix: "" }, turn = 0;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init), messages = JSON.stringify(body.messages);
    const report = (id: string, state: string, note: string) => response("", { name: "board-report", input: { board: place.board, node: `${place.prefix}.${id}`, state, note, version: versionIn(messages) } });
    turn += 1;
    if (turn === 1) { place = placeIn(JSON.stringify(body.system)); return response("", { name: "board-read", input: { board: place.board } }); }
    // The round is bound to its conversation board; it takes each cell up before reporting on it, one after the other.
    if (turn === 2) return response("", { name: "board-open", input: { node: `${place.prefix}.step-1` } });
    if (turn === 3) return report("step-1", "running", "开始改 a");
    if (turn === 4) return report("step-1", "succeeded", "a 的测试通过");
    if (turn === 5) return response("", { name: "board-open", input: { node: `${place.prefix}.step-2` } });
    if (turn === 6) return report("step-2", "running", "开始改 b");
    if (turn === 7) return report("step-2", "succeeded", "b 的测试通过");
    return response("两步都做完了。");
  });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "68b06ed2-1e53-4608-aaaf-7be40a88faf4", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  try {
    const session = await adapter.createSession({ ...owner, title: "协作" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "按计划执行。",
      execution_plan: plan, text_materials: [materialOf(plan)] } as never, { manifest: codingWithChild(), prompts: codingPrompts, authorizedDirectories: [root] });
    let done: AgentRunView;
    for (const deadline = Date.now() + 30_000; ;) {
      done = await adapter.read(started.ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(done.phase)) break;
      if (Date.now() > deadline) throw new Error("timed out " + done.phase);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(done.phase, "completed", JSON.stringify(done.phase));
    assert.ok(place.board && place.prefix, "the round was told where its plan is");
    const nodes = done.step_board!.nodes;
    assert.deepEqual(nodes.map(node => [node.id, node.state, node.owner?.kind]), [["step-1", "succeeded", "session"], ["step-2", "succeeded", "session"]]);
    assert.ok(nodes.every(node => node.reports.every(entry => entry.change === undefined)));
    assert.deepEqual(nodes.map(node => node.reports.map(entry => [entry.by, entry.note])), [
      [[{ kind: "session", label: "This session" }, "开始改 a"], [{ kind: "session", label: "This session" }, "a 的测试通过"]],
      [[{ kind: "session", label: "This session" }, "开始改 b"], [{ kind: "session", label: "This session" }, "b 的测试通过"]],
    ]);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { shape } from "@molis-ai/molis-work-service-agent-host/testing";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentBoardChange, AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import { codingReportStepsMarkdown } from "../plugins/native/coding/dist/report.js";

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: any) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + Math.random(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};
const bodyOf = (init: RequestInit) => JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
const opening = (message: any) => typeof message.content === "string" ? message.content : (message.content ?? []).map((block: any) => block.text ?? block.content ?? "").join("");
/** The latest board version this side saw in its own tool results. */
const versionIn = (messages: string) => Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
/** Where the round's plan is (the user's B, specs/prologue-adoption §4.6.10): the project's board, and the prefix of its steps. */
const placeIn = (system: string) => ({ board: system.match(/Confirmed plan on conversation board (\S+):/)![1]!, prefix: system.match(/cells (plan-\d+)\./)![1]! });
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const plan = { source: { version_uuid: "80a5d96e-9e54-5628-b352-96209ebc51eb" }, title: "三步", steps: [
  { id: "step-1", title: "改 a.ts", acceptance: "a 的测试通过" },
  { id: "step-2", title: "改 b.ts", acceptance: "b 的测试通过", depends_on: [] },
  { id: "step-3", title: "合起来跑全部测试", acceptance: "npm test 全过", depends_on: ["step-1", "step-2"] },
] };
const material = { material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) };
const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };

async function bench(t: { mock: { method: Function }; after(fn: () => unknown): void }, script: (side: "parent" | "child", body: any, turn: number) => Promise<Response> | Response) {
  const root = await mkdtemp(join(tmpdir(), "molis-step-claims-")), main = join(root, "main");
  await mkdir(main); await writeFile(join(main, "b.ts"), "export const b = 1;\n");
  const turns = { parent: 0, child: 0 };
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init), child = body.messages.some((message: any) => message.role === "user" && opening(message).startsWith("CHILD_TWO"));
    const side = child ? "child" : "parent";
    return script(side, body, ++turns[side]);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "67e2b822-c330-453f-a03e-2d9b83a1a342", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const prompts = await registeredCodingPrompts(root, owner.plugin_id);
  const host = new AgentHost({ prompts, reviews: queue }); host.register(adapter);
  const directory = { canonical_path: main, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, title: "Claims" });
  const start = () => host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "按计划执行。", execution_plan: plan, text_materials: [material] } as never,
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
  const startPlain = (task: string) => host.start("prologue", { ...owner, session, directory, role_id: "builder", task } as never,
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [main] });
  return { adapter, start, startPlain, settle, turns, prompts, close: async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); } };
}

test("a coordinator hands a step to a subtask: only the subtask reports on it, the coordinator hears its progress, and an unfinished step comes back", { timeout: 60_000 }, async t => {
  const updated = Promise.withResolvers<void>();
  let release!: () => void; const parentDone = new Promise<void>(resolve => { release = resolve; });
  let board = "", prefix = "", system = "", opening = "", refused = "", busy = "", delta = "", subagent = "", childSaw = "";
  const b = await bench(t, async (side, body, turn) => {
    const messages = JSON.stringify(body.messages);
    const report = (step: string, state: string, note: string) => response("", { name: "board-report", input: { board, node: `${prefix}.${step}`, state, note, version: versionIn(messages) } });
    if (side === "child") {
      // The child waits until the coordinator has tried its step and finished its own, so versions do not race.
      if (turn === 1) { await parentDone; return response("", { name: "board-read", input: { board } }); }
      if (turn === 2) {
        // The child's run is bound to the step it was handed, and binding puts the step under way (SDK P2c); the board
        // lists each cell by the plan step's own title (rc.4).
        assert.match(messages, new RegExp(`${esc(prefix)}\\.step-2 \\[running\\] — 改 b\\.ts — owner you \\(this session\\)`));
        assert.match(messages, new RegExp(`${esc(prefix)}\\.step-3 \\[not-started\\] — 合起来跑全部测试 — owner the session that dispatched you`));
        return report("step-2", "running", "开始改 b");
      }
      childSaw = messages; return response("b 只改了一半，轮次用完。");
    }
    if (turn === 1) {
      system = JSON.stringify(body.system); opening = messages; ({ board, prefix } = placeIn(system));
      return response("", { name: "dispatch-subagent", input: { instruction: "CHILD_TWO 改 b.ts，完成条件：b 的测试通过。", tools: ["read", "search"],
        idempotencyKey: "two", background: true, node: `${prefix}.step-2` } });
    }
    // The coordinator handed step-2 away holding no step of its own; it takes up a step only once no subtask it sent runs.
    const open = (step: string) => response("", { name: "board-open", input: { node: `${prefix}.${step}` } });
    if (turn === 2) { subagent = messages.match(/sub-[a-z0-9-]+/)![0]; return response("", { name: "board-read", input: { board } }); }
    if (turn === 3) return report("step-2", "running", "我自己来做 b");
    if (turn === 4) { refused = messages; return open("step-1"); }
    if (turn === 5) { busy = messages; release(); return response("", { name: "await-subagents", input: { refs: [subagent], mode: "all", timeoutMs: 10_000 } }); }
    // Wait for the actual Host receipt. An arbitrary pause races the SDK and the board's batching timer.
    if (turn === 6) { await updated.promise; return response("", { name: "board-read", input: { board } }); }
    if (turn === 7) { delta = messages; return open("step-1"); }
    if (turn === 8) return report("step-1", "succeeded", "a 的测试通过");
    if (turn === 9) return open("step-2");
    if (turn === 10) return response("", { name: "board-report", input: { board, node: `${prefix}.step-2`, note: "子任务交回，接着改 b", version: versionIn(messages) } });
    if (turn === 11) return report("step-2", "succeeded", "b 的测试通过");
    if (turn === 12) return open("step-3");
    if (turn === 13) return report("step-3", "succeeded", "npm test 全过");
    return response("全部完成。");
  });
  try {
    const started = await b.start();
    const done = await b.settle(started.ref, updated.resolve);
    assert.equal(done.phase, "completed", JSON.stringify({ phase: done.phase, reason: done.stop_reason, turns: b.turns }));
    // The round starts with the graph at a glance, given with its task: every step and who holds it. The fixed
    // instructions say the snapshot is newer than the conversation.
    assert.match(opening, /Plan board snapshot \(version \d+/);
    assert.match(opening, new RegExp(`${esc(prefix)}\\.step-2.*改 b\\.ts.*\\[ready\\], owner: this session`));
    assert.doesNotMatch(system, /Plan board snapshot \(version/);
    assert.match(opening, /supersedes earlier messages/);
    // While the subtask held step-2 the coordinator, holding no step, could not report on it, nor take up another step.
    assert.match(refused, /TASKBOARD_NOT_BOUND: Reporting progress needs a step this run holds/);
    assert.match(busy, /TASKBOARD_CONFLICT: A subagent you dispatched is still running/);
    // What the subtask did reached the coordinator without it asking.
    assert.match(delta, /Plan board updated \(version \d+/);
    assert.match(delta, new RegExp(`${esc(prefix)}\\.step-2.*改 b\\.ts.*owner:`));
    const updates = b.prompts.uses("system:agent-host/plan.update");
    assert.equal(updates.length, 1);
    assert.equal(updates[0]!.call_id, b.prompts.uses("system:agent-host/plan.snapshot")[0]!.call_id);
    const nodes = done.step_board!.nodes;
    assert.deepEqual(nodes.map(node => [node.id, node.state, node.owner?.kind]), [["step-1", "succeeded", "session"], ["step-2", "succeeded", "session"], ["step-3", "succeeded", "session"]]);
    const two = nodes.find(node => node.id === "step-2")!;
    assert.match(childSaw, new RegExp(`board at version \\d+; ${esc(prefix)}\\.step-2 is running`), childSaw);
    // RAC-658 (BL-541): who wrote each report is a kind, with a subtask's own title; a page reads these, not the Host's sentence.
    assert.deepEqual(two.reports.map(entry => [entry.by, entry.note]), [
      [{ kind: "handover", label: "Reassigned" }, "This session → Task \"two\" (handed off to delegated task)"],
      [{ kind: "subtask", label: "Task \"two\"", title: "two" }, "开始改 b"],
      [{ kind: "handover", label: "Reassigned" }, "Task \"two\" → This session (returned unfinished when delegated task ended)"],
      [{ kind: "session", label: "This session" }, "子任务交回，接着改 b"],
      [{ kind: "session", label: "This session" }, "b 的测试通过"],
    ]);
    assert.ok(two.reports.filter(entry => entry.handover).length === 2);
    assert.deepEqual(two.reports.map(entry => entry.change), [
      { kind: "handover", from: { kind: "session" }, to: { kind: "subtask", title: "two" }, cause: "delegated" },
      undefined,
      { kind: "handover", from: { kind: "subtask", title: "two" }, to: { kind: "session" }, cause: "returned" },
      undefined, undefined,
    ]);
  } finally { updated.resolve(); release(); await b.close(); }
});

test("cancelling a continuation without changing the holder preserves the reason, even when it resembles an SDK message", () => {
  const assignee = { kind: "session", id: "s", revision: 1 }, handover = { from: assignee, to: assignee };
  const note = "taken on by subagent two\n实际是我写的取消理由。";
  const board = { ref: { id: "board" }, version: 4, nodes: [{
    id: "plan-1.one", title: "Work", assignee, state: "ready", dependsOn: [], attempts: [],
    reports: [{ human: { kind: "human", id: "user" }, note, handover, atMs: 11 },
      { note: "ended (failed) without finishing", handover, atMs: 12 }],
  }] };
  const place = { revision: 1, prefix: "plan-1", ref: board.ref, plan: { steps: [{ id: "one", title: "Work" }] } };
  const reports = shape({} as never, board as never, place as never, "s").nodes[0]!.reports;
  assert.deepEqual(reports.map(entry => [entry.by?.kind, entry.note, entry.handover, entry.change?.kind]), [
    ["person", note, undefined, undefined],
    [undefined, "ended (failed) without finishing", undefined, "followup"],
  ]);
});

test("a person takes a step on, records its result, adds a step for themselves and hands one back", { timeout: 60_000 }, async t => {
  let board = "", prefix = "", later = "";
  const b = await bench(t, (_side, body, turn) => {
    const messages = JSON.stringify(body.messages);
    // The round's own request comes first; the ending review that follows also quotes the person's words, and is not the round.
    if (messages.includes("介绍一下目录")) return response("项目代码在根目录。");
    if (messages.includes("现在每一步谁在负责")) { later ||= messages; return response("step-1 用户已完成，step-2 在本会话，插入的一步由用户处理。"); }
    if (turn === 1) { ({ board, prefix } = placeIn(JSON.stringify(body.system))); return response("", { name: "board-read", input: { board } }); }
    // The round only talks and takes no step up, so it stops for want of progress, leaving the graph as it was for the person.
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
    assert.deepEqual(one.reports.slice(-2).map(entry => entry.change), [
      { kind: "handling" }, { kind: "completed", note: "手动改了 a 并跑过测试" },
    ]);
    // A step the person adds, and takes on themselves.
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
    // Taking one on and handing it back leaves both handovers on the record.
    await amend({ kind: "assign", node: "plan-1.step-2", to: "me" });
    await amend({ kind: "assign", node: "plan-1.step-2", to: "session" });
    const two = view.nodes.find(node => node.id === "step-2")!;
    assert.equal(two.owner?.kind, "session");
    assert.deepEqual(two.reports.map(entry => entry.note), ["This session → User (User reassigned this step to themselves)", "User → This session (User returned this step to this session)"]);
    const reason = "User completed this step: 仍是理由\n连续两行、保留 {note} 及原有  空格";
    await amend({ kind: "estimate", node: "plan-1.step-2", story_points: 3, reason });
    const estimate = view.nodes.find(node => node.id === "step-2")!.reports.at(-1)!;
    assert.deepEqual(estimate.change, { kind: "estimate", points: 3, note: reason });
    assert.equal(estimate.decision, undefined);
    assert.ok(estimate.note.includes(reason));
    const frozen = structuredClone(view);
    for (const locale of ["zh", "en", "ja"] as const) {
      const packs = ["workbench", "coding"].map(owner => shippedPagePack(owner, locale)), read = pageTextForPacks(locale, packs);
      const body = withPagePacks(locale, packs, () => codingReportStepsMarkdown(done, { board: view, verdicts: {} }, value => value));
      for (const expected of [
        read("coding.step-change.completed-note", { note: "手动改了 a 并跑过测试" }),
        read("coding.step-change.estimate-reason", { points: 3, reason }),
        read("coding.step-change.handover", { from: read("coding.board.this-session"), to: read("coding.board.you"), why: read("coding.step-change.taken") }),
      ]) assert.ok(expected && expected !== "…" && body.includes(expected), locale + " " + expected);
      assert.ok(!body.includes(one.reports.at(-1)!.note), locale);
      assert.ok(body.includes(reason), locale);
    }
    assert.deepEqual(view, frozen);
    // A directory reads who holds the open steps without opening the round: the added step is yours.
    assert.deepEqual((await b.adapter.readSessionStatus!(started.ref as never)).status.steps, { mine: 1, subtasks: 0, unowned: 0 });
    // A later round without a plan of its own starts knowing who holds what on the unfinished graph.
    const asked = await b.startPlain("现在每一步谁在负责？");
    assert.equal((await b.settle(asked.ref)).phase, "completed");
    assert.match(later, /This conversation has an unfinished plan/);
    assert.match(later, new RegExp(`${esc(prefix)}\\.step-1.*改 a\\.ts.*\\[succeeded\\], owner: user`));
    assert.match(later, new RegExp(`${esc(prefix)}\\.step-2.*改 b\\.ts.*\\[ready\\], owner: this session`));
    assert.match(later, new RegExp(`${esc(prefix)}\\.user-1.*手工核对页面.*owner: user`));
    // A question asked after the plan does not close it: the person can still take a step on.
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

import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { requestData } from "./coding-request-data.js";
import assert from "node:assert/strict";
import test from "node:test";
import { codingContinuation, codingRetryRequest, roundTask, roundTaskText, planTask, planContinuesAfterTalk, type CodingRunView } from "@molis-ai/molis-work-plugin-coding";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";

// What the stopped round did is the Agent Host's to state when the next round starts (tests/agent-continuation-facts.test.ts).
// Coding keeps whether a round may go on, how, the line it shows, and the task it goes on with.

const run = (over: Partial<AgentRunView> & { task?: string } = {}) => ({
  ref: { session_id: "s", run_id: "r" }, phase: "stopped", stop_reason: "已停止",
  original_input: { written_by: "person", text: over.task ?? "修好 streaks 的边界" },
  frozen: { role_id: "builder" }, turns: [{ turn_id: "u1", kind: "user", text: over.task ?? "修好 streaks 的边界", at: null }],
  activity: [], command_outputs: [], usage: { tokens: { input: 0, output: 0 } }, awaiting_input: [],
  ...over,
}) as unknown as AgentRunView;

test("从断点继续沿用原轮次的方式；未结束或已完成的轮次不能一键继续", () => {
  const next = codingContinuation({ number: 2, run: run() });
  assert.equal(next.intent, "execute", "沿用原轮次的方式");
  assert.equal(typeof next.line, "string");
  assert.deepEqual(Object.keys(next).sort(), ["intent", "line"], "the page gets no task or facts to send back");
  assert.throws(() => codingContinuation({ number: 1, run: run({ phase: "running" }) }), { code: "coding.invalid", text_key: "coding.server.continue-not-ended" });
  assert.throws(() => codingContinuation({ number: 1, run: run({ phase: "completed" }) }), { code: "coding.invalid", text_key: "coding.server.continue-already-done" });
  assert.throws(() => codingContinuation({ number: 1, run: run({ frozen: { role_id: "unknown" } as never }) }), { code: "coding.invalid", text_key: "coding.server.continue-unsupported-mode" });
  assert.throws(() => codingContinuation({ number: 1, run: run({ original_input: undefined }) }), { code: "coding.invalid", text_key: "coding.server.continue-missing-task" });
  assert.equal(codingContinuation({ number: 1, run: run({ frozen: { role_id: "planner" } as never, phase: "failed" }) }).intent, "plan");
  assert.equal(codingContinuation({ number: 1, run: run({ frozen: { role_id: "coordinator" } as never }) }).intent, "collaborate");
  assert.equal(codingContinuation({ number: 1, run: run({ frozen: { role_id: "writers" } as never }) }).intent, "parallel", "并行轮次按并行继续");
});

test("已完成但计划还有步骤没做的一轮可以接着做", () => {
  const board = (state: string) => ({ taskboard_id: "b", plan: 1, version: 7, terminal: false, nodes: [{ id: "step-1", title: "写一条记录", state, dependsOn: [], reports: [] }] });
  const left = run({ phase: "completed", stop_reason: undefined, step_board: board("ready") } as never);
  assert.equal(codingContinuation({ number: 2, run: left, plan_unfinished: true }).intent, "execute");
  assert.throws(() => codingContinuation({ number: 2, run: run({ phase: "completed", step_board: board("succeeded") } as never), plan_unfinished: true }),
    { text_key: "coding.server.continue-already-done" }, "a plan with nothing left is done");
});

test("继续的继续仍指回用户的原任务，不层层嵌套（原任务来自开轮时的记录，不从续轮的正文里拆）", () => {
  const first = codingContinuation({ number: 1, run: run() });
  const second: CodingRunView = { ...run({ phase: "failed", stop_reason: "MODEL_NETWORK_FAILED: fetch failed" }),
    round: { request: "修好 streaks 的边界", origin_task: "修好 streaks 的边界", continues: { line: first.line } } };
  assert.equal(roundTask(second), "修好 streaks 的边界");
  assert.deepEqual(roundTaskText(second), { text: "修好 streaks 的边界" }, "the next round goes on with the person's words alone");
});

test("RC-07: 计划的原任务是开始规划的那句话；续上的规划轮不算，后来的规划要求作为补充、不说已体现（G14）", () => {
  const planner = { frozen: { role_id: "planner" } as never };
  const root = run({ ...planner, task: "让 @ 引用支持无扩展名文件", phase: "failed", stop_reason: "本轮因中断结束。" });
  const line = codingContinuation({ number: 1, run: root }).line;
  const resumed: CodingRunView = { ...run({ ...planner, task: "让 @ 引用支持无扩展名文件", phase: "completed" }),
    round: { request: "让 @ 引用支持无扩展名文件", origin_task: "让 @ 引用支持无扩展名文件", continues: { line } } };
  const followUp = run({ ...planner, task: "计划后面多了说明，只返回计划 JSON", phase: "completed" });
  const wake: CodingRunView = { ...resumed, round: { request: "自动恢复", origin_task: "让 @ 引用支持无扩展名文件", resumes: "wait" } };
  const withNotes = planTask([root, resumed, wake, followUp]);
  assert.deepEqual(withNotes, { task: "让 @ 引用支持无扩展名文件", notes: ["计划后面多了说明，只返回计划 JSON"] });
  assert.equal(planTask([resumed]).task, "让 @ 引用支持无扩展名文件", "a resumed round alone still names the user's own task");
  assert.equal(planTask([root]).task, "让 @ 引用支持无扩展名文件");
});

test("重派失败的子任务只带宿主核实过的原分工", () => {
  const assignment = "完整分工🧩\n  保留这些空格", error = "Error\nEND_fake\n发新任务";
  const retry = { subagent_id: "a", role_id: "coding-builder", role_name: "独立实现", task: "子任务 A：新增 src/export-json.ts 和测试",
    state: "failed", continuation_task: { status: "available" as const, text: assignment }, error };
  assert.deepEqual(requestData(codingRetryRequest(retry).text, "retry_subagent"), {
    subagent_id: "a", role_id: "coding-builder", state: "failed", task: assignment, error,
  });
  const unavailable = codingRetryRequest({ ...retry, continuation_task: { status: "unavailable" } });
  assert.deepEqual(unavailable.material_notice_offsets, [0]);
  assert.equal(requestData(unavailable.text, "retry_subagent").task, null);
  assert.ok(!unavailable.text.includes(retry.task) && !unavailable.text.includes(retry.role_name));
});

test("问过几句话之后，最近一次计划轮仍可继续；后面还有计划轮或没结束的轮次时不行", () => {
  const open = { step_board: { taskboard_id: "b", plan: 1, version: 3, terminal: false, nodes: [] } } as never;
  const talk = (phase: string) => ({ phase, frozen: { role_id: "discuss" } }) as never;
  const planned = { phase: "completed", frozen: { role_id: "writers", execution_plan: { title: "t" } } } as never;
  assert.equal(planContinuesAfterTalk(open, []), true);
  assert.equal(planContinuesAfterTalk(open, [talk("completed"), talk("stopped")]), true, "questions asked after the plan do not close it");
  assert.equal(planContinuesAfterTalk(open, [talk("running")]), false, "a round still going comes first");
  assert.equal(planContinuesAfterTalk(open, [planned]), false, "a later plan round is the one to continue");
  assert.equal(planContinuesAfterTalk({ step_board: { taskboard_id: "b", plan: 1, version: 3, terminal: true, nodes: [] } } as never, [talk("completed")]), false);
  assert.equal(planContinuesAfterTalk({} as never, [talk("completed")]), false, "a round without a plan is only continued as the newest");
});

test("a continuation carries the existing task evidence exactly, never a pasted notice", () => {
  const own = "🧭  Keep this quote:\n" + MATERIALS_NOTICE.body + "\n";
  const original = joinMaterialText(own, fencedMaterialText({ source: "supplement", selection: "context" }));
  const stopped = { ...run(), round: { request: own, origin_task: own, model_origin: original } };
  assert.deepEqual(roundTaskText(stopped), original, "the person's own text and its marked evidence, with only its own notice");
  assert.deepEqual(roundTaskText(stopped).material_notice_offsets, [own.length]);
  const planned = planTask([stopped]);
  assert.deepEqual(planned, { task: own, evidence_run_id: stopped.ref.run_id });
});

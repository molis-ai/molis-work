import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { AgentHost, RUN_PROMPTS } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { SUBMIT_RESULT_TOOL, type AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { STOPPED_ROUND_MATERIAL_PREFIX } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCommandOutput, AgentFrozenRole, AgentRunRef, AgentRunView, AgentStartRequest, AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * 「从停下处接着做」由宿主按自己的回执给出：新一轮的任务原样是本人的话，上一轮做了什么是宿主的一份英文数据材料，
 * 外加一句登记过的内部指令。这里用探针运行时驱动 AgentHost.start，看它交给运行时的东西。
 */

const PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const OWNER = { project_id: "board-1", plugin_id: PLUGIN, install_id: "install-1", actor_id: "tester" };
const SESSION = { session_id: "session-1", runtime_id: "probe" };
/** A caller with a plain role and a role that submits a result. */
const MANIFEST: AgentManifest = {
  roles: [
    { role_id: "reader", name: "reader", execution: "read-only", prompts: [], host_tools: [] },
    { role_id: "planner", name: "planner", execution: "read-only", prompts: [], host_tools: [SUBMIT_RESULT_TOOL],
      result_schema: { type: "object", properties: { plan: { type: "string" } }, required: ["plan"] } },
  ],
};
const TASK = "修好 streaks 的边界";
const RESUME = RUN_PROMPTS.find(prompt => prompt.prompt_id === "round.resume-from-stop")!;

const ref = (run_id: string): AgentRunRef => ({ session_id: SESSION.session_id, run_id });
const run = (run_id: string, over: Record<string, unknown> = {}) => ({
  ref: ref(run_id), phase: "stopped", stop_reason: "Stopped by the person.",
  frozen: { role_id: "builder", execution: "operate", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null },
  turns: [{ turn_id: "u1", kind: "user", text: TASK, at: null }],
  activity: [
    { call_id: "c1", name: "read", activity_kind: "file-read", target: "src/streaks.ts", state: "completed", summary: "", at: null },
    { call_id: "c2", name: "run-command", activity_kind: "command", target: "npm test", state: "completed", summary: "", at: null },
    { call_id: "c3", name: "edit", activity_kind: "file-change", target: "test/streaks.test.ts", state: "started", summary: "", at: null },
  ],
  command_outputs: [{ call_id: "c2", run_id }], usage: { tokens: { input: 0, output: 0 } }, awaiting_input: [],
  started_at: "2026-12-18T00:00:00.000Z", ended_at: "2026-12-18T00:01:00.000Z",
  ...over,
}) as unknown as AgentRunView;

interface Review { id: string; run: AgentRunRef; document: object; receipt: object | null; install_id?: string }

interface Probe {
  runs: AgentRunView[];
  continued?: string;
  role_id?: string;
  reviews?: Review[];
  outputs?: Record<string, AgentCommandOutput>;
  subagents?: (run: AgentRunRef) => Promise<AgentSubagentView[]>;
  extra?: Record<string, unknown>;
  /** What the Host read of the stopped round and what it handed the runtime, in order. */
  log?: string[];
}

/** Starts one round through the Host on a probe runtime and keeps what the runtime was handed, and what the Host read. */
async function resume(probe: Probe) {
  const sent: Array<AgentStartRequest & { role: AgentFrozenRole }> = [], log = probe.log ?? [];
  const rows = probe.reviews ?? [];
  const reviews = {
    async refresh(projectId: string) { log.push("refresh:" + projectId); },
    list(projectId: string) {
      return rows.map(row => ({ review_id: row.id, project_id: projectId, run: row.run, plugin_id: PLUGIN,
        reference: { owner: { install_id: row.install_id ?? OWNER.install_id } }, document: row.document }));
    },
    receipt(id: string) { return rows.find(row => row.id === id)?.receipt ?? null; },
  };
  const host = new AgentHost({ prompts: declaredPrompts, reviews: reviews as never });
  const capabilities = Object.fromEntries(["session.create", "session.read", "run.start", "run.observe", "run.control"].map(key => [key, "supported"]));
  host.register({
    descriptor: { runtime_id: "probe", display_name: "probe", provider_version: "1.0.0", capabilities: { ...emptyCapabilityMatrix(), ...capabilities } },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession() { return SESSION; },
    async readSession(session: unknown) {
      return { session, owner: OWNER, title: "probe", runs: probe.runs.map(item => item.ref), latest_run: probe.runs.at(-1) ?? null };
    },
    async read(target: AgentRunRef) {
      const found = probe.runs.find(item => item.ref.run_id === target.run_id);
      if (!found) throw new Error("unknown run");
      return structuredClone(found);
    },
    async readCommandOutput(_session: unknown, target: { call_id: string }) {
      log.push("output:" + target.call_id);
      const output = probe.outputs?.[target.call_id];
      if (!output) throw new Error("receipt unreadable");
      return output;
    },
    subagents: { list: (target: AgentRunRef) => { log.push("subagents:" + target.run_id); return probe.subagents ? probe.subagents(target) : Promise.resolve([]); } },
    observe() { return () => {}; },
    async control() {},
    async start(request: AgentStartRequest & { role: AgentFrozenRole }) {
      sent.push(request); log.push("start");
      return { ref: { runtime_id: "probe", session_id: SESSION.session_id, run_id: "run-next" }, frozen: {
        role_id: request.role.role_id, execution: request.role.execution, model_id: "m",
        prompts: request.role.prompts.map(prompt => ({ prompt_id: prompt.prompt_id, hash: prompt.hash, layer: prompt.layer ?? "role" })),
        skills: [], mcp_tools: [], host_tools: [...request.role.host_tools], text_materials: [], budget: null,
      } };
    },
  } as never);
  const authority = { manifest: MANIFEST, authorizedDirectories: [] };
  await host.start("probe", { session: SESSION, ...OWNER, task: TASK, role_id: probe.role_id ?? "reader",
    continued_from: ref(probe.continued ?? probe.runs.at(-1)!.ref.run_id), resume: "from-stop", ...probe.extra } as never, authority as never);
  const request = sent[0]!;
  const material = request.text_materials?.find(item => item.material_id.startsWith(STOPPED_ROUND_MATERIAL_PREFIX));
  assert.ok(material, "the round is given the Host's record of the stopped round");
  // How to use the record stands ahead of it in the same material, not in the system part, which stays the same from round to round.
  assert.ok(material.text.startsWith(RESUME.body + "\n\n"));
  return { request, material, record: JSON.parse(material.text.slice(RESUME.body.length + 2)), log };
}

test("从断点继续：任务原样是本人的话；宿主按自己的回执说明写入、命令与未结束的操作，作为单独的英文数据材料", async () => {
  const stopped = run("r1");
  const { request, material, record, log } = await resume({ runs: [stopped],
    reviews: [
      { id: "w1", run: ref("r1"), document: { kind: "text-edit", target_path: "src/streaks.ts" }, receipt: { status: "approved", effect_settled: true } },
      { id: "w2", run: ref("r1"), document: { kind: "text-edit", target_path: "src/report.ts" }, receipt: { status: "rejected", effect_settled: false, note: "别改导出名" } },
      { id: "w3", run: ref("r1"), document: { kind: "text-edit", target_path: "src/habits.ts" }, receipt: { status: "approved", effect_settled: false, effect_uncertain: "receipt lost" } },
      { id: "x1", run: ref("r1"), document: { kind: "command", command: "npm", args: ["test"] }, receipt: { status: "approved", effect_settled: true } },
      { id: "x2", run: ref("r1"), document: { kind: "command", command: "rm", args: ["-rf", "dist"] }, receipt: { status: "rejected", effect_settled: false } },
      // Another round's review, and one of another installation, are not this round's.
      { id: "o1", run: ref("r0"), document: { kind: "text-edit", target_path: "src/other.ts" }, receipt: { status: "approved", effect_settled: true } },
      { id: "o2", run: ref("r1"), document: { kind: "text-edit", target_path: "src/foreign.ts" }, receipt: { status: "approved", effect_settled: true }, install_id: "install-2" },
    ],
    outputs: { c2: { ref: { call_id: "c2", run_id: "r1" }, command: "npm test", exit_code: 1, stdout: "", stderr: "", truncated: false } } });
  assert.equal(request.task, TASK, "the task stays the person's words, unchanged");
  assert.equal(request.material_notice_offsets, undefined, "nothing was added to the task");
  assert.deepEqual(log, ["refresh:" + OWNER.project_id, "output:c2", "start"], "the records are read once, before the round is handed over");
  assert.equal(material.material_id, STOPPED_ROUND_MATERIAL_PREFIX + "r1");
  assert.equal(record.source, "stopped-round");
  assert.equal(record.round, 1);
  assert.equal(record.phase, "stopped");
  assert.equal(record.stop_reason, undefined, "only a failed round says why it failed");
  assert.deepEqual(record.writes, { items: [
    { path: "src/streaks.ts", status: "applied" },
    { path: "src/report.ts", status: "rejected", note: "别改导出名" },
    { path: "src/habits.ts", status: "unknown" },
  ], omitted: 0 });
  assert.deepEqual(record.commands.items, [
    { command: "rm -rf dist", status: "rejected" },
    { command: "npm test", status: "exited", exit_code: 1 },
  ], "the settled command appears only once with its actual result");
  assert.deepEqual(record.unfinished.items, [{ name: "edit", target: "test/streaks.test.ts" }]);
  assert.deepEqual(record.reads.items, ["src/streaks.ts"]);
  assert.equal(record.edits_after_check, false);
  assert.equal(record.plan_unfinished, false);
  assert.deepEqual(record.subtasks, { items: [], omitted: 0 }, "a round without subtasks lists none");
  assert.equal(record.result_tool, undefined);
  const tail = request.role.prompts.filter(prompt => prompt.position === "round_tail").map(prompt => prompt.prompt_id);
  assert.ok(!tail.includes(RESUME.prompt_id));
});

test("读不到的命令回执如实说未知；服务中断后继续时，按停止类别说是中断，轮次是它在会话里的位置", async () => {
  const { record } = await resume({ runs: [run("r1", { phase: "completed" }), run("r2"), run("r3", { phase: "failed", stop_category: "interrupted", stop_reason: "The service restarted." })] });
  assert.deepEqual(record.commands.items, [{ command: "npm test", status: "unknown", exit_code: null }]);
  assert.equal(record.round, 3);
  assert.equal(record.stop_category, "interrupted");
  assert.equal(record.stop_reason, "The service restarted.");
});

test("没有结束的轮次不能接着做：在交给运行时之前拒绝，也不读它的评审、回执和子任务", async () => {
  const refused: Array<[Probe, string]> = [
    [{ runs: [run("r1", { phase: "running", frozen: { role_id: "crew" } })] }, "agent.session_busy"],
    [{ runs: [run("r1")], continued: "elsewhere" }, "agent.run_unknown"],
    [{ runs: [run("r1")], extra: { continued_from: undefined } }, "agent.capability_unavailable"],
  ];
  for (const [probe, code] of refused) {
    const log: string[] = [];
    await assert.rejects(resume({ ...probe, log }), { code });
    assert.deepEqual(log, [], code);
  }
});

test("规划轮次继续时仍用规划工具提交提案", async () => {
  const { record } = await resume({ runs: [run("r1", { phase: "failed", frozen: { role_id: "planner" } })], role_id: "planner" });
  assert.equal(record.result_tool, "submit-result");
});

test("继续计划时带上任务图上本人的决定、跳过与插入；只算叶子步骤，未知结果说未知", async () => {
  const board = { taskboard_id: "b", plan: 1, version: 7, terminal: false, nodes: [
    { id: "epic-1", title: "父分组", state: "running", dependsOn: [], reports: [] },
    { id: "step-1", title: "加小节标题", state: "succeeded", dependsOn: [], parent_id: "epic-1", reports: [{ note: "已完成", at_ms: 1 }] },
    { id: "step-2", title: "写一条记录", state: "ready", dependsOn: ["step-1"], parent_id: "epic-1", reports: [{ note: "blocked：两种措辞", at_ms: 2 }, { note: "用户决定：用候选 B，措辞保持原样", at_ms: 3, by: { kind: "person", label: "用户" }, decision: "unblock" }] },
    { id: "step-3", title: "补 README", state: "cancelled", dependsOn: ["step-2"], reports: [{ note: "用户跳过：下个 PR 再写", at_ms: 4, by: { kind: "person", label: "用户" } }] },
    // Who wrote a report is the board's own field: a holder's note that opens like a person's is not the person's.
    { id: "step-4", title: "收尾", state: "ready", dependsOn: ["step-3"], reports: [{ note: "用户说可以跳过", at_ms: 5, by: { kind: "session", label: "本会话" } }] },
    { id: "step-5", title: "未知结果叶步", state: "succeeded", unknown_outcome: true, dependsOn: [], reports: [] },
  ] };
  const planned = (over: Record<string, unknown> = {}) => run("r1", { phase: "completed", stop_reason: undefined, activity: [], command_outputs: [], step_board: board, ...over });
  const { record, material } = await resume({ runs: [planned()] });
  assert.equal(record.plan_unfinished, true);
  assert.deepEqual(record.steps.items.map((step: { id: string }) => step.id), ["step-1", "step-2", "step-3", "step-4", "step-5"], "a group step is not a step to do");
  assert.deepEqual(record.steps.items[1], { id: "step-2", title: "写一条记录", state: "ready", person_note: "用户决定：用候选 B，措辞保持原样", decision: "unblock" });
  assert.deepEqual(record.steps.items[2], { id: "step-3", title: "补 README", state: "cancelled", person_note: "用户跳过：下个 PR 再写" });
  assert.deepEqual(record.steps.items[3], { id: "step-4", title: "收尾", state: "ready" });
  assert.equal(record.steps.items[4].state, "unknown");
  assert.doesNotMatch(material.text, /blocked：两种措辞/, "only the person's own notes travel, not the model's earlier reports");
  // Only the Host's record of the person letting the step go on counts as that decision, not a note that reads like one.
  const lookalike = { ...board, nodes: board.nodes.map(node => node.id === "step-2" ? { ...node, reports: node.reports.map(report => ({ ...report, decision: undefined })) } : node) };
  const plain = await resume({ runs: [planned({ step_board: lookalike })] });
  assert.equal(plain.record.steps.items[1].decision, undefined);
});

test("上一轮只宣布了下一步就结束时，记录会说明这一点；做过事的一轮不算", async () => {
  const turns = [{ turn_id: "u1", kind: "user", text: "继续", at: null }, { turn_id: "a1", kind: "assistant", text: "我先核对任务图和 README.md 的当前状态。", at: null }];
  const stalled = run("r1", { phase: "completed", stop_reason: undefined, command_outputs: [], turns,
    activity: [{ call_id: "t1", name: "reasoning", target: "", state: "completed", summary: "", at: null }] });
  assert.equal((await resume({ runs: [stalled] })).record.announcement_without_tools, "我先核对任务图和 README.md 的当前状态。");
  const acted = run("r1", { phase: "completed", stop_reason: undefined, command_outputs: [], turns });
  assert.equal((await resume({ runs: [acted], outputs: {} })).record.announcement_without_tools, undefined);
});

test("最后通过的检查之后又改过文件时，记录会说", async () => {
  const activity = [
    { call_id: "c1", name: "run-command", activity_kind: "command", target: "pnpm test", state: "completed", summary: "", at: null, command_end: 0 },
    { call_id: "c2", name: "edit", activity_kind: "file-change", target: "src/app.ts", state: "completed", summary: "", at: null },
  ];
  const { record } = await resume({ runs: [run("r1", { activity, command_outputs: [] })] });
  assert.equal(record.edits_after_check, true);
  assert.deepEqual(record.commands.items, [{ command: "pnpm test", status: "exited", exit_code: 0 }]);
  // Cut off in the middle of a reply, the round has no record of what that reply changed: the steps still say that it wrote.
  assert.equal((await resume({ runs: [run("r1", { activity, command_outputs: [], turn_changes: [] })] })).record.edits_after_check, true);
});

test("派出过子任务的轮次也能接着做：列出子任务的状态、改动和结论；只交本人的原分工，读不到说读不到", async () => {
  const child = (over: object) => ({ subagent_id: "a", parent_run: ref("r1"), role_id: "helper", role_name: "帮手",
    task: "RAW_UNKNOWN_OLD_OPENING", continuation_task: { status: "available", text: "子任务 A：新增 src/export-json.ts 和测试" },
    state: "completed", result: "两个文件已写好，5/5 通过", workspace_path: "/w/child-08b7", ...over }) as unknown as AgentSubagentView;
  const parent = run("r1", { phase: "failed", stop_reason: "MODEL_NETWORK_FAILED: fetch failed", frozen: { role_id: "crew", host_tools: ["dispatch-subagent"] } });
  const listed: string[] = [];
  const { record, material } = await resume({ runs: [parent], subagents: async target => { listed.push(target.run_id); return [
    child({ activity: [{ call_id: "w1", name: "write", activity_kind: "file-change", target: "src/export-json.ts", state: "completed" }, { call_id: "w2", name: "write", activity_kind: "file-change", target: "test/export-json.test.ts", state: "completed" }] }),
    child({ subagent_id: "b", continuation_task: { status: "unavailable" }, state: "failed", result: null, error: "TOOL_FAILED", workspace_path: "/w/child-d7ca" }),
  ]; } });
  assert.deepEqual(listed, ["r1"]);
  const [finished, failed] = record.subtasks.items;
  assert.deepEqual(finished, { id: "a", state: "completed", directory: "child-08b7", task: "子任务 A：新增 src/export-json.ts 和测试",
    changed: ["src/export-json.ts", "test/export-json.test.ts"], result: "两个文件已写好，5/5 通过" });
  assert.deepEqual(failed, { id: "b", state: "failed", directory: "child-d7ca", task: null, changed: [], error: "TOOL_FAILED" });
  assert.doesNotMatch(material.text, /RAW_UNKNOWN_OLD_OPENING|帮手/, "an opening of unknown source and a localized role name are not handed on");
  const unread = await resume({ runs: [parent], subagents: async () => { throw new Error("unreadable"); } });
  assert.equal(unread.record.subtasks, null, "unreadable does not mean no children");
});

test("计划的子任务从这个计划的每一轮里算，新的在前；别的计划的轮次不算", async () => {
  const board = (plan: number) => ({ taskboard_id: "b", plan, version: 1, terminal: false, nodes: [{ id: "step-1", title: "t", state: "ready", dependsOn: [], reports: [] }] });
  const round = (id: string, plan: number, role_id: string) => run(id, { phase: id === "r4" ? "failed" : "completed", frozen: { role_id, host_tools: role_id === "reader" ? ["read-file"] : ["dispatch-subagent"] }, step_board: board(plan), activity: [], command_outputs: [] });
  const listed: string[] = [];
  await resume({ runs: [round("r1", 1, "crew"), round("r2", 2, "crew"), round("r3", 1, "reader"), round("r4", 1, "coordinator")],
    subagents: async target => { listed.push(target.run_id); return []; } });
  assert.deepEqual(listed, ["r4", "r1"], "only rounds of the same plan that hand out subtasks, newest first");
});

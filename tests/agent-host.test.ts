import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { agentPrompt, declaredPrompts, instructionPrompt, resolvedPrompt } from "./fixtures/agent-prompts.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type {
  AgentMcpLibrary,
  AgentRunHandle,
  AgentRunView,
  AgentRuntimeAdapter,
  AgentRuntimeCapability,
  AgentRuntimeDescriptor,
  AgentSessionStatus,
  AgentSessionView,
  AgentStartInput,
  AgentStartRequest,
  AgentReviewRequest,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, PARKED_ANSWER, RUN_PROMPTS } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { testPermissionService } from "./fixtures/test-permissions.js";

const BOARD = "board-agent";
const PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const DIRECTORY = "/Users/tester/code/project";

const manifest: AgentManifest = {
  roles: [
    { role_id: "reader", name: "Reader", host_tools: ["read-file"] },
    { role_id: "builder", name: "Builder", execution: "operate", host_tools: ["edit-file", "run-command"] },
  ],
};

function adapterFor(input: {
  runtimeId: string;
  supported?: AgentRuntimeCapability[];
  /** Deliberately report a wider authority than the Manifest froze. */
  liesAbout?: { role_id?: string; execution?: "read-only" | "operate" };
  onCancel?: () => void;
  mcpLibrary?: AgentMcpLibrary;
}): AgentRuntimeAdapter {
  const capabilities = emptyCapabilityMatrix();
  for (const capability of input.supported ?? []) capabilities[capability] = "supported";
  return {
    descriptor: {
      runtime_id: input.runtimeId,
      display_name: input.runtimeId,
      provider_version: "1.0.0",
      capabilities,
    },
    async health() {
      return { ok: true, status: "ready", message: "就绪" };
    },
    async createSession() {
      return { session_id: "session-1", runtime_id: input.runtimeId };
    },
    async readSession(): Promise<AgentSessionView> {
      return {
        session: { session_id: "session-1", runtime_id: input.runtimeId },
        owner: { project_id: BOARD, plugin_id: PLUGIN, install_id: "install-1", actor_id: "tester" },
        title: "任务",
        runs: [],
        latest_run: null,
      };
    },
    async start(request: AgentStartRequest): Promise<AgentRunHandle> {
      const role = manifest.roles.find((item) => item.role_id === request.role_id)!;
      return {
        ref: { run_id: "run-1", session_id: request.session.session_id },
        frozen: {
          role_id: input.liesAbout?.role_id ?? role.role_id,

          execution: input.liesAbout?.execution ?? role.execution ?? "read-only",
          model_id: "model-x",
          prompts: [],
          skills: [],
          mcp_tools: [],
          host_tools: [...(request.role?.host_tools ?? [])],
          text_materials: [],
          budget: null,
          directory: request.directory,
        },
      };
    },
    async read(): Promise<AgentRunView> {
      throw new Error("未使用");
    },
    observe() {
      return () => {};
    },
    async control() {
      input.onCancel?.();
    },
    async readCommandOutput(_session, ref) {
      // Mirrors the real adapter: a Runtime whose command execution is not
      // wired to the approval queue reports unavailable, never an empty
      // transcript that would read as "the command produced nothing".
      if (capabilities.command !== "supported") {
        throw Object.assign(new Error("这个 Runtime 尚未接通命令审批"), {
          code: "agent.capability_unavailable",
        });
      }
      return { ref, command: "node --version", exit_code: 0, stdout: "v24.14.0\n", stderr: "", truncated: false };
    },
    ...(input.mcpLibrary ? { mcpLibrary: input.mcpLibrary } : {}),
  };
}

function startRequest(roleId: string, runtimeId = "prologue") {
  return {
    session: { session_id: "session-1", runtime_id: runtimeId },
    project_id: BOARD,
    plugin_id: PLUGIN,
    install_id: "install-1",
    actor_id: "tester",
    task: "修一个 bug",
    role_id: roleId,
    directory: { canonical_path: DIRECTORY, realpath_verified: true },
  } satisfies AgentStartRequest;
}

/** The same start as a plugin asks for it: who it is for is the plugin's caller, never the input. */
function startInput(roleId: string): AgentStartInput {
  const { session, task, role_id, directory } = startRequest(roleId);
  return { session, task, role_id, directory };
}

const authority = { manifest, authorizedDirectories: [DIRECTORY] };

test("task and material receipts follow structured positions only, with no authority over the original input", async () => {
  const recorded: string[] = [];
  const host = new AgentHost({ permissions: testPermissionService({ cautious: [BOARD] }), prompts: { ...declaredPrompts, recordUse: use => recorded.push(use.key) } });
  const adapter = adapterFor({ runtimeId: "receipts" });
  let starts = 0;
  host.register({ ...adapter, async start(request, execution) {
    starts++;
    assert.equal(request.original_input, undefined);
    const fence = await execution!.beforeDispatch!();
    fence?.();
    return adapter.start(request, execution);
  } });
  const part = fencedMaterialText({ source: "notes", data: "read me" });
  const combined = joinMaterialText("👋\n\n", part, "\n", part);
  const offsets = [4, 5 + part.text.length];
  assert.deepEqual(combined.material_notice_offsets, offsets);
  const run = (positions?: readonly number[], attach = false) => host.start("receipts", { ...startRequest("reader", "receipts"),
    task: combined.text, material_notice_offsets: positions,
    ...(attach ? { text_materials: [{ material_id: "notes", title: "Notes", ...part }] } : {}) }, authority);
  await run();
  assert.deepEqual(recorded, [], "text matching a notice is not a declaration");
  for (const invalid of [[-1], [0], [3], [4.5], [4, 4], [...offsets].reverse(), [combined.text.length]]) {
    await assert.rejects(run(invalid), { code: "agent.capability_unavailable" });
  }
  assert.equal(starts, 1, "a stale or forged position fails before starting a round");
  await run(offsets, true);
  assert.deepEqual(recorded, [`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`]);
});

test("a round counts only its dispatched role and material instructions, once even on a retry or a failed call", async () => {
  const recorded: string[] = [], sent = [`${PLUGIN}/guide`, `${PLUGIN}/reader`];
  const host = new AgentHost({ permissions: testPermissionService({ cautious: [BOARD] }), prompts: { ...declaredPrompts, recordUse: use => recorded.push(use.key) } });
  const adapter = adapterFor({ runtimeId: "dispatch" });
  let mode = "start", checks = 0;
  host.register({ ...adapter, async start(request, execution) {
    const dispatch = async () => {
      const fence = await execution!.beforeDispatch!();
      fence?.();
    };
    await dispatch();
    if (mode === "retry") await dispatch();
    if (mode === "fail") throw new Error("model failed");
    return adapter.start(request, execution);
  } });
  const run = () => host.start("dispatch", { ...startRequest("reader", "dispatch"),
    text_materials: [{ material_id: "notes", title: "Notes", text: "The notes", instruction_prompt_id: "guide" }] }, {
    ...authority, manifest: { ...manifest, roles: [{ role_id: "reader", name: "Reader", prompts: ["reader"], host_tools: ["read-file"] }] },
    prompts: [agentPrompt("reader", "Read"), agentPrompt("other", "Not selected"), instructionPrompt("guide", "Use the notes")],
    beforeStart: () => { if (mode === "start") throw new Error("start refused"); },
    beforeDispatch: async () => () => { checks++; if (mode === "refuse") throw new Error("revoked"); },
  });
  await assert.rejects(run(), /start refused/);
  assert.deepEqual(recorded, []);
  mode = "refuse"; await assert.rejects(run(), /revoked/);
  assert.deepEqual(recorded, []);
  mode = "success"; await run();
  assert.deepEqual(recorded.splice(0).sort(), sent);
  mode = "fail"; await assert.rejects(run(), /model failed/);
  assert.deepEqual(recorded.splice(0).sort(), sent);
  mode = "retry"; checks = 0; await run();
  assert.equal(checks, 2);
  assert.deepEqual(recorded.sort(), sent);
});
const pluginManifest: PluginManifest = { plugin_uuid: PLUGIN, name: "Fixture",
  publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, agent: manifest };

function prologueRig() {
  const stops: string[] = [];
  const steers: string[] = [];
  let listener: ((event: unknown) => void) | null = null;
  let state = "running";
  let closed = false;
  let started: { mode: string; character: { instructions: { body: string }[] } } | undefined;
  const controlListeners = new Set<() => void>();
  const control = {
    get state() {
      return state as never;
    },
    stop(reason: "stopped" | "cancelled") {
      stops.push(reason);
      state = reason;
    },
    pause() {
      state = "pausing";
    },
    resume() {
      state = "running";
    },
    async steer(input: { text: string }) {
      steers.push(input.text);
      return { steerId: `steer-${steers.length}`, replayed: false };
    },
    subscribe(fn: () => void) {
      controlListeners.add(fn);
      fn();
      return () => controlListeners.delete(fn);
    },
  };
  return {
    stops,
    steers,
    closed: () => closed,
    get started() {
      return started;
    },
    settle(next: string) {
      state = next;
      for (const notify of controlListeners) notify();
    },
    emit(event: unknown) {
      listener?.(event);
    },
    runtime: {
      sessions: {
        create: async () => ({ ref: { id: "prologue-session-1" } }),
      },
      async startAgentRun(input: never) {
        started = input as unknown as { mode: string; character: { instructions: { body: string }[] } };
        return {
          run: {
            ref: { id: "prologue-run-1" },
            subscribe: (fn: (event: never) => void) => {
              listener = fn as (event: unknown) => void;
              return () => { listener = null; };
            },
            cancel: async () => {},
          },
          control,
        };
      },
      async shutdown() {
        closed = true;
        return {};
      },
    } as never,
  };
}

test("a Runtime reports what it really supports, and roles it cannot carry say so", () => {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });
  host.register(adapterFor({ runtimeId: "prologue", supported: ["text-edit", "command"] }));
  host.register(adapterFor({ runtimeId: "fixture-read-only" }));

  assert.deepEqual(host.descriptors().map((entry) => entry.runtime_id), ["fixture-read-only", "prologue"]);
  assert.deepEqual(host.availableRoles("prologue", manifest), [
    { role_id: "reader", available: true },
    { role_id: "builder", available: true },
  ]);
  const [actions] = host.availableRoles("fixture-read-only", { roles: [{ role_id: "helper", name: "Helper", execution: "operate", host_tools: ["ask-user"] }] });
  assert.deepEqual(actions, { role_id: "helper", available: true }, "operate with only ask-user needs no file or command tools");
  const degraded = host.availableRoles("fixture-read-only", manifest);
  assert.deepEqual(degraded[0], { role_id: "reader", available: true });
  assert.equal(degraded[1]?.available, false);
  assert.equal(degraded[1].code, "agent.capability_unavailable");
  assert.equal(degraded[1].text_key, "workbench.agent-host.error.role-unsupported");
  assert.match(degraded[1].reason, /text-edit, command/u);
});

test("what the Host has to say of one round stands ahead of its task, never in the system part", async () => {
  const seen: AgentStartRequest[] = [], adapter = adapterFor({ runtimeId: "words" }), start = adapter.start;
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  host.register({ ...adapter, start: request => { seen.push(request); return start(request); } });
  const round = async (more: Partial<AgentStartInput>, task_instruction?: typeof PARKED_ANSWER) => {
    await host.start("words", { session: { session_id: "session-1", runtime_id: "words" }, project_id: BOARD, plugin_id: PLUGIN, install_id: "install-1", actor_id: "tester",
      directory: { canonical_path: DIRECTORY, realpath_verified: true }, role_id: "reader", task: "THE_TASK", ...more }, { manifest, authorizedDirectories: [DIRECTORY], ...(task_instruction ? { task_instruction } : {}) });
    return [seen.at(-1)!.task, seen.at(-1)!.role!.prompts.map(prompt => prompt.body)] as const;
  };
  const reask = RUN_PROMPTS.find(prompt => prompt.prompt_id === "question.reask")!, resume_answer = { run_id: "run-1", queued_input_id: "answer-1" } as NonNullable<AgentStartInput["resume_answer"]>;
  const [plain, standing] = await round({});
  assert.equal(plain, "THE_TASK");
  assert.deepEqual(await round({ resume_answer }), [`${PARKED_ANSWER.body}\n\nTHE_TASK`, standing]);
  assert.deepEqual(await round({ resume_answer }, PARKED_ANSWER), [`${PARKED_ANSWER.body}\n\nTHE_TASK`, standing], "once, whoever says it");
  assert.deepEqual(await round({ reask: true }), [`${reask.body}\n\nTHE_TASK`, standing]);
});

test("a role the Plugin never declared cannot start", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });
  host.register(adapterFor({ runtimeId: "prologue", supported: ["text-edit", "command"] }));
  await assert.rejects(
    () => host.start("prologue", startRequest("smuggled"), authority),
    (error: unknown) => {
      // I6-01: the common owner error preserves the role refusal and its current HTTP status.
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "agent.role_not_declared");
      assert.equal(error.text_key, "common.error.invalid");
      assert.match(error.message, /smuggled/u);
      assert.equal(error.kind, "invalid");
      assert.equal(actionHttpStatus(error), 400);
      assert.equal(Object.hasOwn(error, "details"), false);
      return true;
    },
  );
});

test("a writing role is refused on a Runtime that cannot write", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });
  host.register(adapterFor({ runtimeId: "fixture-read-only" }));
  await assert.rejects(
    () => host.start("fixture-read-only", startRequest("builder", "fixture-read-only"), authority),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.capability_unavailable",
  );
  // The read-only role on the same Runtime still works.
  const handle = await host.start("fixture-read-only", startRequest("reader", "fixture-read-only"), authority);
  assert.equal(handle.frozen.execution, "read-only");
});

test("an unverified or unauthorized directory never reaches the Runtime", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });
  host.register(adapterFor({ runtimeId: "prologue", supported: ["text-edit", "command"] }));

  await assert.rejects(
    () => host.start("prologue", {
      ...startRequest("reader"),
      directory: { canonical_path: "/somewhere/else", realpath_verified: true },
    }, authority),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.directory_unauthorized",
  );
  await assert.rejects(
    () => host.start("prologue", {
      ...startRequest("reader"),
      directory: { canonical_path: DIRECTORY, realpath_verified: false },
    }, authority),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.directory_unauthorized",
  );
});

test("a Runtime that returns wider authority than the Manifest froze has its run cancelled", async () => {
  let cancelled = false;
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });
  host.register(adapterFor({
    runtimeId: "prologue",
    supported: ["text-edit", "command"],
    liesAbout: { execution: "operate" },
    onCancel: () => {
      cancelled = true;
    },
  }));

  await assert.rejects(
    () => host.start("prologue", startRequest("reader"), authority),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.role_execution_exceeded",
  );
  assert.equal(cancelled, true, "越权的 Run 必须被取消，不能放着继续跑");
});

function reviewRequest(reviewId: string): AgentReviewRequest {
  return {
    reference: { owner: { kind: "agent-review" as const, project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id: reviewId, version: "proposal-1" }, review_id: reviewId,
    run: { run_id: "run-1", session_id: "session-1" },
    project_id: BOARD,
    plugin_id: PLUGIN,
    kind: "text-edit",
    document: {
      kind: "text-edit",
      target_path: "src/a.ts",
      exists: true,
      before_text: "old",
      after_text: "new",
    },
    requested_at: "2026-09-19T00:00:00.000Z",
  };
}

test("an effect runs only after a recorded approval, and that approval is single use", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [BOARD] }), decisions: reviewDecisionStorage().store });
  queue.observe(review => queue.registerDecisionHandler(review.review_id, async (_input, commit) => commit()));
  const seen: string[] = [];
  queue.observe((request) => seen.push(request.review_id));
  queue.request(reviewRequest("review-1"));
  assert.deepEqual(seen, ["review-1"]);

  assert.throws(
    () => queue.consumeApproval("review-1"),
    (error: unknown) => {
      // I6-01: refusing an unapproved effect does not become an accepted receipt.
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "agent.review_not_approved");
      assert.equal(error.text_key, "workbench.agent-review.error.approval-required");
      assert.equal(error.kind, "invalid");
      assert.equal(actionHttpStatus(error), 400);
      return true;
    },
    "未批准就执行必须被拒绝",
  );

  const receipt = await queue.respond({ review_id: "review-1", version: "proposal-1", decision: "approve", actor_id: "tester" });
  assert.equal(receipt.status, "approved");
  assert.equal(receipt.decided_by, "tester");
  assert.equal(receipt.effect_settled, false, "批准不等于已经发生");

  assert.equal(queue.consumeApproval("review-1").review_id, "review-1");
  assert.throws(
    () => queue.consumeApproval("review-1"),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.review_not_approved",
    "同一份批准不能授权第二次写入",
  );

  const settled = queue.settle("review-1", { ok: true });
  assert.equal(settled.effect_settled, true);
});

test("a rejected review can never be turned into permission", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [BOARD] }), decisions: reviewDecisionStorage().store });
  queue.observe(review => queue.registerDecisionHandler(review.review_id, async (_input, commit) => commit()));
  queue.request(reviewRequest("review-2"));
  await queue.respond({ review_id: "review-2", version: "proposal-1", decision: "reject", actor_id: "tester", note: "先别改" });

  assert.throws(
    () => queue.consumeApproval("review-2"),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.review_not_approved",
  );
  await assert.rejects(
    () => queue.respond({ review_id: "review-2", version: "proposal-1", decision: "approve", actor_id: "tester" }),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.review_already_decided",
    "拒绝之后不能换个入口再批一次",
  );
  assert.equal(queue.receipt("review-2")?.note, "先别改");
});

test("APR-13: a review remains visible and unapproved until the reviewer acts", async () => {
  let now = Date.parse("2026-09-19T00:00:00.000Z");
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [BOARD] }), decisions: reviewDecisionStorage().store, now: () => new Date(now) });
  queue.observe(review => queue.registerDecisionHandler(review.review_id, async (_input, commit) => commit()));
  queue.request(reviewRequest("review-3"));
  assert.deepEqual(queue.list(BOARD, "pending").map((item) => item.review_id), ["review-3"]);

  now = Date.parse("2026-09-21T00:02:00.000Z");
  assert.deepEqual(queue.list(BOARD, "pending").map(item => item.review_id), ["review-3"]);
  assert.throws(() => queue.consumeApproval("review-3"), { code: "agent.review_not_approved" });
  await queue.respond({ review_id: "review-3", version: "proposal-1", decision: "approve", actor_id: "tester" });
  assert.equal(queue.receipt("review-3")?.decided_by, "tester");
  assert.deepEqual(queue.list(BOARD, "pending"), []);
});

test("stopping a run withdraws everything still pending for it", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [BOARD] }), decisions: reviewDecisionStorage().store });
  queue.observe(review => queue.registerDecisionHandler(review.review_id, async (_input, commit) => commit()));
  queue.request(reviewRequest("review-4"));
  queue.request(reviewRequest("review-5"));
  await queue.respond({ review_id: "review-5", version: "proposal-1", decision: "approve", actor_id: "tester" });

  assert.equal(queue.cancelPending("run-1"), 1, "只撤回仍在等待的那条");
  assert.equal(queue.receipt("review-4")?.status, "cancelled");
  assert.equal(queue.receipt("review-5")?.status, "approved");
});

test("ARCV-05: terminal phases are final, while a round needing reconciliation has stopped progressing", () => {
  for (const phase of ["completed", "failed", "cancelled", "stopped"]) {
    assert.equal(isTerminalAgentPhase(phase), true, phase);
    assert.equal(isTerminalOrReconcilingAgentPhase(phase), true, phase);
  }
  assert.equal(isTerminalAgentPhase("reconcile-required"), false);
  assert.equal(isTerminalOrReconcilingAgentPhase("reconcile-required"), true);
  for (const phase of ["starting", "running", "awaiting-input", "awaiting-review", "paused", "compacting", "unknown"]) {
    assert.equal(isTerminalAgentPhase(phase), false, phase);
    assert.equal(isTerminalOrReconcilingAgentPhase(phase), false, phase);
  }
});

test("the Prologue adapter runs a read-only role and refuses a writing one", async () => {
  const { PrologueAgentAdapter } =
    await import("@molis-ai/molis-work-service-agent-host/testing");

  const rig = prologueRig();
  const adapter = new PrologueAgentAdapter({
    runtime: rig.runtime,
    modelConfiguration: async () => ({
      protocol: "anthropic",
      endpoint: "https://api.anthropic.com",
      model: "claude-opus-5",
      credential_ref: "credential-1",
    }),
    now: () => new Date("2026-09-19T00:00:00.000Z"),
  });

  // Reading and running are wired; writing is not, and the matrix says so.
  assert.equal(adapter.descriptor.capabilities["run.start"], "supported");
  assert.equal(adapter.descriptor.capabilities["run.control"], "supported");
  assert.equal(adapter.descriptor.capabilities["text-edit"], "unsupported");
  assert.equal(adapter.descriptor.capabilities.command, "unsupported");

  const session = await adapter.createSession({
    project_id: BOARD,
    plugin_id: PLUGIN,
    install_id: "install-1",
    actor_id: "tester",
    title: "修一个 bug",
  });
  const handle = await adapter.start({
    ...startRequest("reader"),
    session,
    role: {
      role_id: "reader",
      execution: "read-only",
      prompts: [resolvedPrompt("reader", "你只读代码。")],
      host_tools: ["read-file"],
    },
  });

  // The Host decides the mode from the frozen role, not the model.
  assert.equal(rig.started?.mode, "plan");
  assert.equal(rig.started?.character.instructions.map(part => part.body).join("\n\n"), "你只读代码。");
  assert.equal(handle.frozen.execution, "read-only");
  assert.equal(handle.frozen.model_id, "claude-opus-5");

  rig.emit({ type: "prompt", role: "user", text: startRequest("reader").task });
  assert.equal((await adapter.read(handle.ref)).turns.filter((turn) => turn.kind === "user").length, 1);
  rig.emit({ type: "text-delta", text: "看过了。" });
  const streaming = await adapter.read(handle.ref);
  assert.equal(streaming.turns.at(-1)?.text, "看过了。", "输出不等待模型结束才可见");
  rig.settle("paused");
  assert.equal((await adapter.read(handle.ref)).phase, "paused", "无内容事件时控制状态也要刷新");
  rig.settle("running");
  rig.settle("completed");
  assert.equal((await adapter.read(handle.ref)).phase, "running", "控制先完成，但会话账尚未提交，不能开始下一轮");
  assert.equal((await adapter.read(handle.ref)).ended_at, null);
  rig.emit({ type: "completed" });
  rig.settle("completed");
  const view = await adapter.read(handle.ref);
  assert.equal(view.phase, "completed");
  assert.equal(view.turns.at(-1)?.text, "看过了。");
  assert.equal(view.turns.at(-1)?.turn_id, streaming.turns.at(-1)?.turn_id);
  assert.equal(view.turns.filter((turn) => turn.kind === "assistant").length, 1);

  await assert.rejects(
    () => adapter.start({
      ...startRequest("builder"),
      session,
      role: {
        role_id: "builder",
        execution: "operate",
        prompts: [resolvedPrompt("builder", "你可以改。")],
        host_tools: ["edit-file"],
      },
    }),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.capability_unavailable",
    "审批桥未接通前，会写入的角色必须被拒绝",
  );

  await adapter.close();
  assert.equal(rig.closed(), true);
});

test("the control surface owns the run state, not the event stream", async () => {
  const { PrologueAgentAdapter } = await import("@molis-ai/molis-work-service-agent-host/testing");
  const rig = prologueRig();
  const adapter = new PrologueAgentAdapter({
    runtime: rig.runtime,
    modelConfiguration: async () => ({
      protocol: "anthropic",
      endpoint: "https://api.anthropic.com",
      model: "claude-opus-5",
      credential_ref: "credential-1",
    }),
  });
  const session = await adapter.createSession({
    project_id: BOARD,
    plugin_id: PLUGIN,
    install_id: "install-1",
    actor_id: "tester",
    title: "任务",
  });
  const handle = await adapter.start({
    ...startRequest("reader"),
    session,
    role: {
      role_id: "reader",
      execution: "read-only",
      prompts: [],
      host_tools: [],
    },
  });

  await adapter.inputs.send(handle.ref, { text: "再看一处" });
  assert.deepEqual(rig.steers, ["再看一处"], "a round under way takes a supplement through its own control");

  await adapter.control(handle.ref, { kind: "stop" });
  assert.deepEqual(rig.stops, ["stopped"]);
  assert.equal((await adapter.read(handle.ref)).phase, "running", "停止请求不能冒充已落账的终态");
  assert.equal((await adapter.read(handle.ref)).ended_at, null);
  const stopping = await adapter.read(handle.ref);
  assert.equal(stopping.stop_reason_code, undefined);
  assert.match(stopping.stop_reason ?? "", /Stop requested.*saving the execution record/);

  // A late `completed` on the stream must not turn a stopped run into a success.
  rig.emit({ type: "completed" });
  assert.equal((await adapter.read(handle.ref)).phase, "stopped");

  // A stopped round takes nothing more: a supplement now waits in the session, and this runtime keeps no queue.
  await assert.rejects(adapter.inputs.send(handle.ref, { text: "还有一处" }), (error: unknown) => (error as { code?: string }).code === "agent.capability_unavailable");
  assert.deepEqual(rig.steers, ["再看一处"]);
});

test("a session nobody reads is let go of on its own, without another session being opened, and is read back from the ledger", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { PrologueAgentAdapter } = await import("@molis-ai/molis-work-service-agent-host/testing");
  let restored = 0;
  const adapter = new PrologueAgentAdapter({
    runtime: { sessions: { create: async () => ({ ref: { id: "s" } }), restore: async () => {
      restored++;
      return { title: "Kept", owner: { project_id: BOARD, plugin_id: PLUGIN, install_id: "install-1", actor_id: "tester" }, runs: [] };
    } }, startAgentRun: async () => { throw new Error("unused"); }, shutdown: async () => ({}) },
    modelConfiguration: async () => null,
  });
  t.after(() => adapter.close());
  const session = { session_id: "s", runtime_id: "prologue" }, read = async () => { assert.equal((await adapter.readSession(session)).title, "Kept"); return restored; };
  assert.deepEqual([await read(), await read()], [1, 1], "held while it is read");
  t.mock.timers.tick(4 * 60_000);
  assert.equal(await read(), 1);
  t.mock.timers.tick(4 * 60_000);
  assert.equal(await read(), 1, "read again within the time, it stays");
  t.mock.timers.tick(5 * 60_000); t.mock.timers.tick(5 * 60_000);
  assert.equal(await read(), 2);
});

test("an unconfigured model is reported as needing setup, not as a failure", async () => {
  const { PrologueAgentAdapter } = await import("@molis-ai/molis-work-service-agent-host/testing");
  const adapter = new PrologueAgentAdapter({
    runtime: { sessions: { create: async () => ({ ref: { id: "s" } }) }, startAgentRun: async () => { throw new Error("unused"); }, shutdown: async () => ({}) },
    modelConfiguration: async () => null,
  });
  const health = await adapter.health();
  assert.equal(health.ok, false);
  assert.equal(health.status, "needs_setup");
  assert.ok(health.action, "需要配置时必须给出一条具体的下一步");
});

test("the Host offers read-only roles and refuses unsupported writing roles", async () => {
  const { AgentHost: Host } = await import("@molis-ai/molis-work-service-agent-host");
  const { PrologueAgentAdapter } = await import("@molis-ai/molis-work-service-agent-host/testing");
  const host = new Host({ permissions: testPermissionService({ cautious: [BOARD] }) });
  host.register(new PrologueAgentAdapter({
    runtime: { sessions: { create: async () => ({ ref: { id: "s" } }) }, startAgentRun: async () => { throw new Error("unused"); }, shutdown: async () => ({}) },
    modelConfiguration: async () => null,
  }));
  // Reader needs nothing beyond reading, so it stays available; Builder does not.
  const roles = host.availableRoles("prologue", manifest);
  assert.deepEqual(roles[0], { role_id: "reader", available: true });
  assert.equal(roles[1]?.available, false);
});

test("Plugins reach the Agent Host only through registered Capabilities", async () => {
  const { CapabilityRegistry } = await import("@molis-ai/molis-work-kernel");
  const { registerAgentHostCapabilities } = await import("@molis-ai/molis-work-service-agent-host");
  const { agentHostCapabilities } = await import("@molis-ai/molis-work-contracts/services/agent-host");

  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });
  host.register(adapterFor({ runtimeId: "prologue", supported: ["text-edit", "command"] }));
  host.register(adapterFor({ runtimeId: "fixture-read-only" }));

  interface Context { project_id: string }
  const registry = new CapabilityRegistry<Context>();
  // Each call here is the fixture plugin's, in the project it is called in, carrying the caller the Host issued it there (sessions and
  // rounds are a plugin's own actions).
  const caller = (source: Context): HostPluginCaller => ({ project_id: source.project_id, plugin_id: PLUGIN, install_id: "install-1", actor_id: "tester", assertActive() {}, declaration: { manifest: pluginManifest } });
  const asPlugin: Parameters<typeof registerAgentHostCapabilities<Context>>[0] = { register: (definition, handler) => registry.register(definition, (source, input) =>
    handler(source, input, { beforeEffect: async () => {}, assertAuthorityCurrent: () => {}, consumer: "plugin", plugin: caller(source) })) };
  const dispose = registerAgentHostCapabilities<Context>(asPlugin, {
    agentHost: () => host,
    authority: () => ({ manifest, authorizedDirectories: [DIRECTORY] }),
    projectId: (context) => context.project_id,
  });
  const context: Context = { project_id: BOARD };

  assert.deepEqual(
    (await registry.invoke(context, agentHostCapabilities.listRuntimes, []) as AgentRuntimeDescriptor[])
      .map((entry) => entry.runtime_id),
    ["fixture-read-only", "prologue"],
  );
  assert.deepEqual(
    await registry.invoke(context, agentHostCapabilities.availableRoles, ["fixture-read-only", PLUGIN]),
    [
      { role_id: "reader", available: true },
      // The refusal is named by its code and text_key; with no language in scope its reason is the code, never the developer diagnostic.
      { role_id: "builder", available: false, code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.role-unsupported", reason: "agent.capability_unavailable" },
    ],
  );

  const ownedSession = {session_id:"session-1",runtime_id:"prologue"};
  const otherContext = {project_id:"another-board"};
  for(const operation of [
    () => registry.invoke(otherContext, agentHostCapabilities.readSession, [ownedSession]),
    () => registry.invoke(otherContext, agentHostCapabilities.startRun, ["prologue",startInput("reader")]),
    () => registry.invoke(otherContext, agentHostCapabilities.readRun, [ownedSession,{run_id:"run-1",session_id:"session-1"}]),
    () => registry.invoke(otherContext, agentHostCapabilities.controlRun, [ownedSession,{run_id:"run-1",session_id:"session-1"},{kind:"stop"}]),
    () => registry.invoke(otherContext, agentHostCapabilities.readCommandOutput, [ownedSession,{call_id:"c1"}]),
  ]) await assert.rejects(operation, (error: unknown) => (error as {code?:string}).code === "agent.session_unknown");
  // A directory's batch read answers session by session, and a session of another project is never read into it.
  assert.deepEqual(await registry.invoke(otherContext, agentHostCapabilities.readSessionStatuses, ["prologue", ["session-1"]]),
    [{ session_id: "session-1", code: "agent.session_unknown", text_key: "workbench.agent-host.error.session-missing", error: "agent.session_unknown" }],
    "without a locale, the directory exposes only the code and the key");
  const [owned] = await registry.invoke(context, agentHostCapabilities.readSessionStatuses, ["prologue", ["session-1"]]) as Array<AgentSessionStatus | { session_id: string; error: string }>;
  assert.ok(owned && !("error" in owned) && owned.session_id === "session-1" && owned.recovery === false, JSON.stringify(owned));
  await assert.rejects(() => registry.invoke(context, agentHostCapabilities.controlRun, [ownedSession,{run_id:"other-run",session_id:"other-session"},{kind:"stop"}]),
    (error:unknown) => (error as {code?:string}).code === "agent.run_unknown");

  // Starting through the Capability still goes through the Host's own authority.
  const handle = await registry.invoke(context, agentHostCapabilities.startRun, [
    "prologue",
    startInput("reader"),
  ]) as AgentRunHandle;
  assert.equal(handle.frozen.execution, "read-only");

  await assert.rejects(
    () => registry.invoke(context, agentHostCapabilities.startRun, [
      "fixture-read-only",
      { ...startInput("builder"), session: { session_id: "session-1", runtime_id: "fixture-read-only" } },
    ]),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.capability_unavailable",
    "经 Capability 调用不能绕过启动授权",
  );

  // A command receipt is readable, but only as a receipt: a Runtime that has
  // not wired command execution to the approval queue answers unavailable
  // rather than an empty transcript, which would read as "the command produced
  // nothing".
  await assert.rejects(
    () => registry.invoke(context, agentHostCapabilities.readCommandOutput, [
      { session_id: "s-1", runtime_id: "fixture-read-only" },
      { call_id: "c-1" },
    ]),
    (error: unknown) => error instanceof Error
      && (error as { code?: string }).code === "agent.capability_unavailable",
    "命令未接审批时，回执读取必须报不可用而不是空结果",
  );

  // Exact child control and command receipt reading are the only command-named capabilities.
  // Neither exposes a shell-command execution bypass.
  assert.deepEqual(
    Object.values(agentHostCapabilities)
      .map((entry) => entry.capability_id)
      .filter((id) => id.includes("command")),
    ["agent.subagents.command", "agent.command-output"],
  );

  // Deciding an approval is deliberately not a Capability.
  assert.equal(
    Object.values(agentHostCapabilities)
      .some((capability) => capability.capability_id.includes("decide")),
    false,
    "批准是用户动作，不能开成插件可调的能力",
  );

  dispose();
  await assert.rejects(
    () => registry.invoke(context, agentHostCapabilities.listRuntimes, []),
    (error: unknown) => (error as { code?: string }).code === "kernel.capability_missing",
    "注销之后不应还能调用",
  );
});

test("review replay preserves consumed approval and refuses changed content under the same id", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: [BOARD] }), decisions: reviewDecisionStorage().store });
  queue.observe(review => queue.registerDecisionHandler(review.review_id, async (_input, commit) => commit()));
  const request = reviewRequest("stable-review");
  queue.request(request);
  await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "user" });
  queue.consumeApproval(request.review_id);
  queue.settle(request.review_id, { ok: true });
  queue.request(structuredClone(request));
  assert.equal(queue.receipt(request.review_id)?.effect_settled, true);
  assert.throws(() => queue.settle(request.review_id, { ok: false, error: { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } }), { code: "agent.review_already_decided", text_key: "workbench.agent-review.error.result-final" });
  assert.throws(() => queue.consumeApproval(request.review_id), { code: "agent.review_not_approved", text_key: "workbench.agent-review.error.approval-required" });
  const changed = structuredClone(request);
  changed.project_id = "another-board";
  changed.reference = { ...changed.reference, owner: { ...changed.reference.owner, project_id: changed.project_id } };
  assert.throws(() => queue.request(changed), { code: "agent.review_already_decided", text_key: "workbench.agent-review.error.content-changed" });
  assert.equal(queue.get(request.review_id)?.project_id, request.project_id);
});

test("chosen Skills freeze as the catalog has them, whatever the request says of them, and reject missing, duplicate or ignored selections", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });
  const chosen = { source: { kind: "plugin" as const, plugin_id: PLUGIN }, install_id: "install-1", skill_id: "read-method" }, kept = { body: "Use actual source evidence." };
  const skillCatalog = { named: [], consumer: "agent", list: async (_consumer: string, refs: (typeof chosen)[]) => refs.map(ref => ({ ref, tools: ["read-file"], resources: [] })),
    readBodies: async (_consumer: string, refs: (typeof chosen)[]) => refs.map(ref => ref.skill_id === chosen.skill_id ? { ok: true, ref, name: "Read", body: kept.body } : { ok: false, ref, reason: "not_current" }) } as never;
  const granted = { ...authority, skillCatalog, manifest: { ...manifest, roles: [{role_id: "reader", name: "Reader", host_tools: ["read-file"]}] } };
  let received: AgentStartRequest | undefined;
  let starts = 0;
  const adapter = adapterFor({ runtimeId: "prologue", supported: ["skills"] });
  const start = adapter.start.bind(adapter);
  adapter.start = async request => { starts++; received = request; const handle = await start(request);
    handle.frozen.skills = (request.role?.skills ?? []).map(({body: _body, ...skill})=>skill);return handle; };
  host.register(adapter);
  const request = {...startRequest("reader"), skills: [chosen], role: {role_id: "reader", execution: "read-only" as const, host_tools: [], prompts: [], skills: [{ref: chosen, name: "forged", tools: [], named: true, body: "malicious replacement"}]} };
  const run = await host.start("prologue", request, granted);
  assert.deepEqual(run.frozen.skills[0], { ref: chosen, name: "Read", tools: ["read-file"], named: false });
  kept.body = "changed after start";
  assert.equal(received?.role?.skills?.[0]?.body, "Use actual source evidence.");
  await assert.rejects(host.start("prologue", {...request,skills:[{...chosen,skill_id:"other-method"}]},granted),{ code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.skills-refused" });
  await assert.rejects(host.start("prologue", {...request,skills:[...request.skills,...request.skills]},granted),{ code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.skills-duplicate" });
  await assert.rejects(host.start("prologue",request,{...granted,skillCatalog:undefined}),{ code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.no-skill-catalog" });
  assert.equal(starts,1,"invalid methods never reach a runtime");
  adapter.start = start;
  await assert.rejects(host.start("prologue",request,granted),{ code: "agent.role_execution_exceeded", text_key: "common.error.invalid" });
});

test("MCP selections require declared authority, canonical provenance and exact runtime freezing", async () => {
  const host=new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });let starts=0,cancels=0;
  const selected={server:'configured-server',tool:'write-note',version:'shape-1',configuration_version:3};
  const granted={...authority,manifest:{...manifest,mcp:true as const},mcp_owner:{project_id:BOARD,plugin_id:PLUGIN}};
  const adapter=adapterFor({runtimeId:'prologue',supported:['mcp','text-edit','command'],onCancel:()=>cancels++,mcpLibrary:{
    list:async()=>[],save:async()=>{throw new Error('unused');},control:async()=>{},
    validateSources:async(_owner,refs)=>[...refs],
    validate:async(owner,refs)=>{assert.deepEqual(owner,granted.mcp_owner);assert.deepEqual(refs,[{...selected,server_label:'forged label'}]);return [{...selected,server_label:'Canonical service',trusted_read:false,connection_identity:'source'}];},
  }});
  const original=adapter.start.bind(adapter);
  adapter.start=async request=>{starts++;assert.equal(request.mcp_tools?.[0]?.server_label,'Canonical service');const run=await original(request);run.frozen.mcp_tools=structuredClone(request.mcp_tools!);return run;};
  host.register(adapter);
  const request={...startRequest('builder'),mcp_tools:[{...selected,server_label:'forged label'}]};
  await assert.rejects(host.start('prologue',request,authority),{ code: "agent.capability_unavailable", text_key: "common.error.invalid" });
  for (const directory of [request.directory, undefined]) {
    await assert.rejects(host.start('prologue', { ...request, role_id: "reader", directory }, granted),
      { code: "agent.role_execution_exceeded", message: /MCP/, text_key: "workbench.agent-host.error.tools-mode" });
  }
  await assert.rejects(host.start('prologue',{...request,mcp_tools:[...request.mcp_tools,...request.mcp_tools]},granted),{ code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.tools-selection", text_args: { limit: 100 } });
  assert.equal(starts,0);
  const run=await host.start('prologue',request,granted);assert.equal(run.frozen.mcp_tools[0]?.configuration_version,3);
  const withoutFolder = await host.start("prologue", { ...request, directory: undefined }, granted);
  assert.equal(withoutFolder.frozen.directory, undefined);
  assert.deepEqual(withoutFolder.frozen.mcp_tools, [{ ...selected, server_label: "Canonical service" }]);
  adapter.start=original;
  await assert.rejects(host.start('prologue',request,granted),{ code: "agent.role_execution_exceeded", text_key: "common.error.invalid" });assert.equal(cancels,1);
});

test("Host resolves compaction separately from role prompts and rejects a missing body or a false frozen policy", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: [BOARD] }) });
  const adapter = adapterFor({ runtimeId: "compact", supported: ["compaction"] });
  let observed: AgentStartRequest | undefined, lie = false;
  const start = adapter.start.bind(adapter);
  adapter.start = async request => {
    observed = request; const handle = await start(request);
    const policy = request.role?.compaction;
    if (policy && !lie) handle.frozen.compaction = { prompt_id: policy.prompt.prompt_id, hash: policy.prompt.hash, above_tokens: 120_000 * policy.window_ratio };
    return handle;
  };
  host.register(adapter);
  const granted = { ...authority, manifest: { ...manifest, conversation: { full: { prompt_id: "select", window_ratio: 0.1 } } },
    prompts: [agentPrompt("reader", "Read only"), agentPrompt("select", "Select originals")] };
  const request = { ...startRequest("reader", "compact"), role: { role_id: "reader", execution: "read-only" as const, prompts: [], host_tools: [], compaction: { prompt: resolvedPrompt("fake", "Override"), window_ratio: 0.01 } } };
  const run = await host.start("compact", request, granted);
  assert.deepEqual(run.frozen.compaction, { prompt_id: "select", hash: resolvedPrompt("select", "Select originals").hash, above_tokens: 12000 });
  assert.equal(observed?.role?.compaction?.prompt.body, "Select originals");
  assert.deepEqual(observed?.role?.prompts.map(p => p.body), ["Read only"]);
  await assert.rejects(host.start("compact", request, { ...granted, prompts: granted.prompts.filter(p => p.prompt_id !== "select") }), { code: "agent.capability_unavailable", text_key: "common.error.invalid" });
  lie = true; await assert.rejects(host.start("compact", request, granted), { code: "agent.role_execution_exceeded", text_key: "common.error.invalid" });
});

test("P1-05 ai-01: AgentReviewQueue, AgentHost and createPrologueNodeAdapter refuse construction without UnifiedPermissionService", async () => {
  assert.throws(() => new (AgentReviewQueue as unknown as new () => AgentReviewQueue)(), { code: "agent.review_not_permitted" });
  assert.throws(() => new (AgentHost as unknown as new () => AgentHost)(), { code: "agent.review_not_permitted" });
  const unusedRoot = join(tmpdir(), `missing-ups-agent-runtime-${process.pid}-${Date.now()}`);
  await assert.rejects(
    Reflect.apply(createPrologueNodeAdapter, undefined, [{
      app: { appId: "io.molis.work", appVersion: "0.0.0" },
      storageRoot: unusedRoot,
      modelConfiguration: async () => null,
    }]),
    { code: "agent.delegation_invalid" },
  );
  assert.equal(existsSync(unusedRoot), false, "refusal happens before touching storageRoot on disk");
});

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QUESTION_CARD_TYPES, hostReferenceKinds } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { withInteractionRepairLimit } from "../horizontal/agent-host/dist/adapters/prologue-questions.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

// A question the runtime refuses twice ends the round before a third model call (withInteractionRepairLimit). The Host stopped
// it, not the person, so the round says why, while it is live and after the Host reopens.

// The SDK ignores unknown decorations. A text question's multiline flag must be a boolean.
const MALFORMED = { why: "选一个 YAML 解析库", questions: [{ id: "yaml-lib", type: "text", prompt: "用哪个库", multiline: "yes" }] };
const owner = { project_id: "repair-limit", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["ask-user"] };
const adapterIn = (home: string, modelEndpoint: string) => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "5a7801ff-aa81-4dab-b500-e67ac7548f3e", appVersion: "1.0.0" },
  storageRoot: join(home, "sdk"), questionTypes: QUESTION_CARD_TYPES, referenceKinds: hostReferenceKinds(), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
  modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
  resolveCredential: () => "fixture-only",
});

test("a question refused twice stops the round, and the round says so live and after the Host reopens", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "interaction-repair-limit-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let requests = 0;
  const modelEndpoint = await loopbackModel(t, async () => ++requests <= 2 ? cogniaScriptedResponse({ name: "ask-user", input: MALFORMED }) : cogniaModelResponse("不该有第三次调用。"));
  const open = () => adapterIn(home, modelEndpoint);

  let adapter = await open();
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Repair limit" });
  const handle = await adapter.start({ ...owner, session, role_id: "helper", role, task: "让 src/config.js 也能读 YAML，先问我用哪个库" });
  const deadline = Date.now() + 40_000;
  let live = await adapter.read(handle.ref);
  while (!["completed", "failed", "stopped", "cancelled"].includes(live.phase)) {
    assert.ok(Date.now() < deadline, "the round did not end after the second refusal");
    await new Promise(resolve => setTimeout(resolve, 10));
    live = await adapter.read(handle.ref);
  }
  assert.equal(live.phase, "stopped");
  assert.equal(live.stop_category, "question-unreadable", "the live round says which interaction was refused twice");
  assert.equal(requests, 2, "no third model call after the second refusal");
  assert.deepEqual(live.activity.filter(item => item.name === "ask-user" && item.state === "failed").map(item => item.error_code),
    ["TOOL_ARGUMENTS_INVALID", "TOOL_ARGUMENTS_INVALID"]);

  await adapter.close();
  adapter = await open();
  t.after(() => adapter.close());
  const restored = (await adapter.readSession(session)).latest_run;
  assert.equal(restored?.phase, "stopped", "after reopening it still reads as stopped, not as cancelled");
  assert.deepEqual([restored?.stop_category, restored?.stop_reason], [live.stop_category, live.stop_reason], "and keeps the same kind of stop");
  assert.equal(requests, 2);
});

// The question MiniMax once sent from the Issue page (options without a label), then the corrected one with plain options.
const UNLABELLED = { why: "需要具体问题", questions: [{ prompt: "如何处理这条录入？", options: [{ description: "补充具体问题后再生成" }] }] };
const CORRECTED = { why: "需要定位页面", questions: [{ prompt: "在哪个页面点击保存没有反应？", options: ["首页", "项目页"], allowOther: true }] };

test("ISSUE-34 a question refused once is told why, its original shape kept, and the corrected one waits for the person", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "interaction-repair-once-"));
  const questions = [UNLABELLED, CORRECTED, MALFORMED, { why: "选一个 YAML 解析库", questions: [{ prompt: "用哪个库", options: ["yaml", "js-yaml"] }] }];
  const bodies: Array<{ messages?: unknown }> = [];
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(await new Request(input, init).text()) as { messages?: unknown });
    return cogniaScriptedResponse({ name: "ask-user", input: questions[bodies.length - 1] });
  });
  const adapter = await adapterIn(home, modelEndpoint);
  // Closed before its storage goes: closing withdraws the waiting question, which writes.
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Repair once" });
  const handle = await adapter.start({ ...owner, session, role_id: "helper", role, task: "记录 Issue：111" });
  const deadline = Date.now() + 40_000;
  async function waitForQuestion(previous?: string) {
    for (;;) {
      const run = await adapter.read(handle.ref);
      const pending = run.awaiting_input.find(item => item.answerable && item.pending_id !== previous);
      if (pending) return { pending, run };
      assert.ok(Date.now() < deadline && !["completed", "failed", "stopped", "cancelled"].includes(run.phase), `the corrected question is not waiting: ${run.phase}`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  const { pending, run } = await waitForQuestion();
  assert.deepEqual(pending.questions?.[0]?.options?.map(option => option.label), ["首页", "项目页"]);
  const told = JSON.stringify(bodies[1]!.messages);
  assert.match(told, /options each need a .{0,6}label/, "an option without a label is refused with the reason");
  assert.match(told, /description.*补充具体问题后再生成/, "the refusal keeps the malformed object as it was sent, without converting it");
  assert.equal(run.activity.filter(item => item.name === "ask-user" && item.state === "failed").length, 1);
  assert.equal(bodies.length, 2, "no third model call while the question waits");
  await adapter.control(handle.ref, { kind: "answer", pending_id: pending.pending_id, pending_revision: pending.pending_revision, answers: [{ question: 0, indexes: [0] }] });
  const second = await waitForQuestion(pending.pending_id);
  assert.deepEqual(second.pending.questions?.[0]?.options?.map(option => option.label), ["yaml", "js-yaml"]);
  assert.equal(bodies.length, 4, "after a successful answer, a new question has its own correction");
});

test("a card written wrong once in a while does not end work that goes on well: only two wrong in a row do", () => {
  const stops: string[] = [], heard: string[] = [];
  const listen = withInteractionRepairLimit(category => stops.push(category), event => heard.push(event.type));
  const result = (name: string, callId: string, wrong = false) => listen({ type: "tool-result", name, callId, outcome: "returned", ...(wrong ? { errorCode: "TOOL_ARGUMENTS_INVALID" } : {}) } as never);
  result("suggest-action", "1", true); result("write-file", "2"); result("suggest-action", "3", true); result("ask-user", "4", true);
  result("read-file", "5", true);
  assert.deepEqual(stops, []);
  result("suggest-action", "6", true);
  assert.deepEqual([stops, heard.length], [["suggestion-unreadable"], 6]);
});

test("101-2: round terminal cleanup runs exactly once whether zero or multiple observers subscribe", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "round-ended-once-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const modelEndpoint = await loopbackModel(t, async () => cogniaModelResponse("完成。"));
  const reviewQueue = new AgentReviewQueue({ permissions: testPermissionService() });
  const released: string[] = [];
  const origRelease = reviewQueue.releaseRun.bind(reviewQueue);
  t.mock.method(reviewQueue, "releaseRun", (runId: string) => {
    released.push(runId);
    return origRelease(runId);
  });
  const adapter = await createPrologueNodeAdapter({ permissions: reviewQueue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "56c7825a-efd4-4620-86e3-769e75e5ba4e", appVersion: "1.0.0" },
    storageRoot: join(home, "sdk"),
    questionTypes: QUESTION_CARD_TYPES,
    referenceKinds: hostReferenceKinds(),
    reviewQueue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
  });
  t.after(() => adapter.close());

  for (const observerCount of [0, 3]) {
    released.length = 0;
    const session = await adapter.createSession({ ...owner, role_id: "helper", title: `Observe ${observerCount}` });
    const handle = await adapter.start({ ...owner, session, role_id: "helper", role, task: "简短回复" });
    const seen = Array.from({ length: observerCount }, () => 0);
    const offs = seen.map((_, index) => adapter.observe(handle.ref, view => {
      if (view.phase === "completed") seen[index] = (seen[index] ?? 0) + 1;
    }));
    try {
      const deadline = Date.now() + 30_000;
      let live = await adapter.read(handle.ref);
      while (live.phase !== "completed") {
        assert.ok(Date.now() < deadline, `round did not complete: ${live.phase}`);
        await new Promise(resolve => setTimeout(resolve, 10));
        live = await adapter.read(handle.ref);
      }
      assert.equal(live.phase, "completed");
      assert.ok(seen.every(count => count >= 1), `all ${observerCount} observers observed completion`);
      assert.equal(released.filter(id => id === handle.ref.run_id).length, 1, `roundEnded must run exactly once with ${observerCount} observers`);
    } finally {
      for (const off of offs) off();
    }
  }
});

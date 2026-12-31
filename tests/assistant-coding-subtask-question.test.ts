import { ensureSystemAgentService, homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import type { AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult, AssistantSubtaskView, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { CODING } from "./fixtures/coding-part.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";

async function until<T>(read: () => Promise<T | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) { const value = await read(); if (value !== undefined) return value; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error(`Not reached: ${label}`);
}

// `parked` runs everything in `live` (64.8–70.6s on CI 50660512046) plus two full Host restarts, a lost-receipt answer,
// request verification, unrelated queue injection, competing concurrent resumes, and duplicate resume
// (local profile: coding send 19.8s, post-restart read 12.2s, invalid answer 13.4s, lost-receipt answer 16.7s, restarts 0.4s+6.6s,
// dup answer 16.7s, competing resume-answer 40.0s; 149.6s total under load). Match assistant-connector-business's 180s budget.
for (const scenario of ["live", "parked", "stop parent", "refused take-back"] as const) test(`SAI-02/06/08/10/15: a part handed to Coding follows its original executor through HTTP (${scenario})`, { timeout: scenario === "parked" ? 180_000 : 90_000 }, async t => {
  const parked = scenario === "parked";
  let delegated = false, coding = false, asked = false, resumed = false;
  const codingBodies: string[] = [], systems: string[] = [];
  // Exercise the hand-back explicitly: the child returns after the parent has finished speaking.
  const childReply = Promise.withResolvers<void>();
  const resumeStarted = Promise.withResolvers<void>(), nextReply = Promise.withResolvers<void>();
  t.after(() => { childReply.resolve(); nextReply.resolve(); });
  const f = await codingProductHost(t, async request => {
    if (resumed) { resumeStarted.resolve(); await nextReply.promise; return reply(undefined, "未调整会议。"); }
    if (request.tools?.some(tool => tool.name === "check-delegated-work")) {
      if (!delegated) { delegated = true; return reply({ name: "delegate-work", input: { title: "Confirm duration", brief: "确认时长再交回", acceptance: "明确时长", role: `plugin:${CODING}/builder` } }); }
      return reply(undefined, "已转交。");
    }
    if (!coding) { await childReply.promise; return reply(undefined, "已完成初次确认。"); }
    codingBodies.push(JSON.stringify(request.messages));
    systems.push(JSON.stringify(request.system));
    if (!asked) { asked = true; return reply({ name: "ask-user", input: { why: "确认时长", questions: [{ id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true }] } }); }
    return reply(undefined, "已确认时长为 45 分钟。");
  }, { memoryExtractAside: true });
  const project = f.project.project_id;
  const call = async <T>(path: string, body?: unknown) => {
    const result = await f.call<T>(project, "/api/assistant" + path, body);
    assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body;
  };
  const parent = await call<AssistantSendResult>("/send", { text: "委托确认时长", request_id: "sai-coding-question-parent" });
  const card = await until(async () => (await call<AssistantWorkView>(`/works/${parent.work.work_id}`)).reviews[0], "whether it may go there");
  await call(`/works/${parent.work.work_id}/reviews/${encodeURIComponent(card.review_id)}`, { decision: "approve", version: card.version });
  const child = await until(async () => (await call<AssistantWorkView>(`/works/${parent.work.work_id}`)).delegated?.[0], "the part");
  const workPath = `/works/${child.work_id}`;
  await until(async () => {
    const view = await call<AssistantWorkView>(`/works/${parent.work.work_id}`);
    return view.rounds[0]?.phase === "completed" ? view : undefined;
  }, "the first parent round finishes").finally(childReply.resolve);
  await until(async () => {
    const view = await call<AssistantWorkView>(`/works/${parent.work.work_id}`);
    return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined;
  }, "original parent handback");
  coding = true;
  await call<AssistantSendResult>("/send", { work_id: child.work_id, text: "请问清准确时长", request_id: "sai-coding-question-start" });
  await until(async () => (await call<AssistantWorkView>(workPath)).rounds.at(-1)?.awaiting_input.length ? true : undefined, "question before shutdown");
  if (parked) await f.restart();
  // The one way in for a sub-task of either kind, and what a request to it comes to.
  const task = workPath + "/subtasks/part", opened = () => call<AssistantSubtaskView>(task), became = async (request: string) => (await call<AgentSubagentRequestResult>(`${task}/requests/${request}`, {})).state;
  const original = await until(async () => { const { part } = await opened(), view = await call<AssistantWorkView>(workPath); return part?.binding && view.rounds.at(-1)?.awaiting_input.length ? { view, binding: part.binding, opens: part.opens } : undefined; }, "executor original question");
  const act = <T extends object>(command: T) => ({ command: { ...command, child_run: original.binding.run }, part: original.binding });
  assert.equal(original.binding.executor.kind, "plugin");
  assert.notEqual(original.binding.executor_session_id, original.binding.run.session_id);
  assert.equal(original.opens?.open.id, original.binding.executor_session_id, "the owner's open target is the business session");
  const question = original.view.rounds.at(-1)!.awaiting_input[0]!;
  assert.equal(Boolean(question.parked), parked);
  const input = { kind: "answer" as const, request_id: "sai-coding-original-answer", pending_id: question.pending_id, pending_revision: question.pending_revision!, answers: [{ question: 0, value: 45 }] };
  if (scenario === "refused take-back") {
    const invoke = ActionService.prototype.invoke;
    let stops = 0;
    const declining = t.mock.method(ActionService.prototype, "invoke", async function (this: ActionService, ...args: Parameters<ActionService["invoke"]>) {
      const action = args[2] as { kind?: string; session_id?: string; run_id?: string } | undefined;
      if (action?.kind === "stop" && action.session_id === original.binding.executor_session_id && action.run_id === original.binding.run.run_id) {
        stops++;
        return { accepted: false };
      }
      return invoke.apply(this, args);
    });
    const request = { kind: "take-back" as const, request_id: "sai-declined-take-back" };
    const refused = await call<AgentSubagentRequestResult>(task, act(request));
    assert.equal(stops, 1);
    assert.ok(refused.state === "not-applied" && refused.reason, JSON.stringify(refused));
    const still = await opened();
    assert.deepEqual(still.part?.binding, original.binding, "the child remains assigned to the original executor");
    assert.deepEqual(still.conversation.questions.filter(one => one.answerable !== false).map(one => one.pending_id), [question.pending_id]);
    declining.mock.restore();
    assert.equal((await call<AgentSubagentRequestResult>(task, act(request))).state, "applied", "an explicit refusal releases the request");
    assert.equal(await became(request.request_id), "applied");
    assert.equal(codingBodies.length, 1);

    // An unavailable old executor is no longer part of this parent's stop operation.
    resumed = true;
    const parentPath = "/works/" + parent.work.work_id;
    const ongoing = await call<AssistantSendResult>("/send", { work_id: parent.work.work_id, request_id: "after-take-back", text: "还有一场会议，请再确认" });
    assert.equal(ongoing.outcome, "started");
    await resumeStarted.promise;
    const missing = t.mock.method(ActionService.prototype, "invoke", async function (this: ActionService, ...args: Parameters<ActionService["invoke"]>) {
      if ((args[2] as { session_id?: string } | undefined)?.session_id === original.binding.executor_session_id)
        throw new ActionError("assistant.executor_unavailable", "The original plugin is no longer enabled.", { text_key: "" });
      return invoke.apply(this, args);
    });
    await call(parentPath + "/control", { kind: "stop" }).finally(nextReply.resolve);
    const stopped = await until(async () => {
      const view = await call<AssistantWorkView>(parentPath);
      return ["stopped", "cancelled"].includes(view.rounds.at(-1)!.phase) ? view : undefined;
    }, "parent stopped despite the former executor being unavailable");
    assert.equal(stopped.rounds.at(-1)?.run_id, ongoing.run_id);
    assert.ok(stopped.delegated?.find(item => item.work_id === child.work_id)?.taken_back);
    missing.mock.restore();
    return;
  }
  if (scenario === "stop parent") {
    await call(`/works/${parent.work.work_id}/control`, { kind: "stop" });
    const stopped = await until(async () => {
      const child = await call<AssistantWorkView>(workPath);
      return child.rounds.at(-1)?.phase === "stopped" || child.rounds.at(-1)?.phase === "cancelled" ? child : undefined;
    }, "the current plugin round stops with the parent");
    assert.equal(stopped.rounds.at(-1)?.run_id, original.binding.run.run_id);
    assert.equal(stopped.rounds.at(-1)?.awaiting_input.length, 0);
    assert.ok(stopped.rounds.at(-1)?.activity.some(item => item.verb === "ask" && item.target.includes("时长")), "the original question stays in the process");
    assert.equal((await call<AgentSubagentRequestResult>(task, act(input))).state, "not-applied", "the old card cannot restart a stopped child");
    assert.equal(codingBodies.length, 1, "stopping the parent cannot answer its child");
    return;
  }
  const invalid = await call<AgentSubagentRequestResult>(task, act({ ...input, request_id: "sai-coding-invalid-answer", answers: [{ question: 0, value: 400 }] }));
  assert.equal(invalid.state, "not-applied", JSON.stringify(invalid));
  // A sub-task is spoken to by its own way alone: the conversation's own routes take none.
  for (const [route, body] of [["/send", { work_id: child.work_id, text: "x", request_id: "sai-old-way-send", subtask: { binding: original.binding, operation: "send" } }], [workPath + "/control", { kind: "stop", request_id: "sai-old-way-stop", subtask: original.binding }]] as const)
    assert.equal((await f.call(project, "/api/assistant" + route, body)).status, 400, route);
  assert.equal((await call<AssistantWorkView>(workPath)).rounds.at(-1)!.awaiting_input[0]!.pending_id, question.pending_id);
  if (parked) {
    const transport = globalThis.fetch;
    let lost = false;
    const drop = t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      const response = await transport(...args);
      const url = args[0] instanceof Request ? args[0].url : String(args[0]);
      if (!lost && url.endsWith(task) && response.ok) {
        await response.arrayBuffer(); lost = true;
        throw new Error("original answer accepted; outer receipt lost");
      }
      return response;
    });
    await assert.rejects(call(task, act(input)), /outer receipt lost/);
    drop.mock.restore();
    await f.restart();
    assert.equal(await became(input.request_id), "applied", "a fresh Host queries the accepted request without answering again");
  } else assert.equal((await call<AgentSubagentRequestResult>(task, act(input))).state, "applied");
  const accepted = await call<AssistantWorkView>(workPath);
  assert.equal((await call<AgentSubagentRequestResult>(task, act(input))).state, "applied", "asked again, it is the same answer");
  assert.equal(accepted.work.work_id, child.work_id);
  if (parked) {
    assert.equal(accepted.rounds.length, original.view.rounds.length, "answer-only never starts a replacement Run");
    const queued = accepted.queued_inputs!.find(one => one.key === `answer.${question.pending_id}`)!;
    assert.equal(queued.left_by?.run_id, original.binding.run.run_id);
    const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
    await adapter.inputs!.send(original.binding.run, { text: "UNRELATED_QUEUE_93", key: "send.unrelated-93", mode: "after-run" });
    const resume = { kind: "resume-answer" as const, request_id: "sai-coding-resume-answer", pending_id: question.pending_id, pending_revision: question.pending_revision! };
    const competing = await Promise.all([resume, { ...resume, request_id: "sai-coding-resume-answer-other" }].map(one => f.call<AgentSubagentRequestResult & { recovery?: string }>(project, "/api/assistant" + task, act(one))));
    const goes = competing.map(one => one.status === 200 && one.body.state === "applied");
    assert.ok(goes.includes(true), JSON.stringify(competing));
    // The other one is refused, or was on its way already and has to be checked. Neither says it went on.
    assert.ok(competing.every((one, at) => goes[at] || one.status === 200 && one.body.state === "not-applied" || one.status === 409 && one.body.recovery === "check_result"), JSON.stringify(competing));
    const went = goes[0] ? resume.request_id : "sai-coding-resume-answer-other";
    assert.equal((await call<AgentSubagentRequestResult>(task, act({ ...resume, request_id: went }))).state, "applied", "the one that went on says so again");
  }
  const after = await until(async () => { const view = await call<AssistantWorkView>(workPath); return view.work.state === "completed" ? view : undefined; }, "Coding original question resumes");
  assert.equal(after.rounds.length, original.view.rounds.length + Number(parked), "only explicit parked continuation adds one Run");
  assert.ok(codingBodies.some(body => body.includes("45")), "the actual executor model request consumed the original answer");
  assert.equal(codingBodies.length, 2, "duplicate answer starts no new model call");
  if (parked) {
    assert.ok(!codingBodies[1]!.includes("UNRELATED_QUEUE_93"), "only the bound answer may enter a delegated resume");
    assert.deepEqual(after.queued_inputs?.map(input => input.text), ["UNRELATED_QUEUE_93"]);
  }
  assert.ok(!codingBodies[1]!.includes("我回答了你在服务重启前问我的那个问题"), "the executor must never receive the localized conversation label as a request");
  const registry = homePrompts(f.home);
  const next = registry.inForce("system:agent-host", "question.resume");
  // How to take up a parked answer is said ahead of the round's task, once, and leaves the system part as it was: that is read again at its cached price.
  assert.ok(!systems[1]!.includes(next.body));
  assert.equal(codingBodies[1]!.split(JSON.stringify(next.body).slice(1, -1)).length - 1, Number(parked));
  assert.equal(registry.uses(next.use.key).length, Number(parked));
  if (parked) {
    assert.ok(codingBodies[1]!.includes("parked-answer"));
    const shown = after.rounds.at(-1)!;
    assert.ok(!codingBodies[1]!.includes(shown.text));
    assert.equal(shown.turns.find(turn => turn.kind === "user" && !turn.steer)?.text, shown.text);
  }
  assert.equal(await became(input.request_id), "applied");
  assert.equal((await call<AssistantWorkView>(`/works/${parent.work.work_id}`)).rounds.length, 2, "ended parent remains ended");
});

import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, applyRunEvent, createPrologueNodeAdapter, emptyPrologueStreamState } from "@molis-ai/molis-work-service-agent-host";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { ActionError, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, type ActionDefinition, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { homePrompts, assistantRoundActions, AssistantStore, installHostUiText, LocalHost, stopOriginalRun, stopOriginalRunWithSettlement } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, presentActivity } from "../apps/local-host/dist/assistant/assistant-service.js";
import { AssistantQuestionDrafts } from "../apps/local-host/dist/assistant/assistant-questions.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}
function reply(tool?: { name: string; input: unknown }, text = "好的。"): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}
const write: ActionDefinition = { capability_id: "fixture.notes.write", operation: "command", action: {
  title: "写笔记", description: "在项目里保存一条笔记", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: ["notes:write"], subject_kinds: [],
  input_schema: { type: "object", properties: { text: { type: "string", title: "内容" } }, required: ["text"] } } };

// PWA-129 PWA-136: an answer goes to its own question; a late or misplaced one starts nothing.
for (const path of ["question card", "composer", "composer disconnected"] as const) test(`${path}: an answer continues its own question; a rejection stays a rejection; a late or misplaced answer or approval starts nothing`, { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-answers-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const written: string[] = [];
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "笔记" }, definitions: [write],
    handlers: [{ ...write, handle(_context, input) { written.push((input as { text: string }).text); return { saved: true }; } }] });
  const answer = "两段。\r\n保留  段落细节。\n".repeat(1_600) + "最后一行 🟢";
  const requests: any[] = [];
  const script = [
    () => reply({ name: "ask-user", input: { why: "要写成几段？" } }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "两段的笔记" } } }),
    () => reply(undefined, "你拒绝了，我没有写。"),
  ];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    requests.push(body);
    return (script[requests.length - 1] ?? (() => reply(undefined, "再说一次。")))();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-answers-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "帮我写一条笔记", request_id: "req-answers-1" }, { project_ref: project });
    const asking = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "waiting-input" ? view : undefined; }, "question");
    const round = asking.rounds[0]!, question = round.awaiting_input[0]!;
    const drafts = new AssistantQuestionDrafts({ store, actorId: "web-user" });
    drafts.save(sent.work.work_id, question.pending_id, { text: answer });
    assert.ok(drafts.read(sent.work.work_id)[question.pending_id]?.text === answer, "the long draft is saved whole");
    const target = { run_id: round.run_id, pending_id: question.pending_id, ...(question.pending_revision !== undefined ? { pending_revision: question.pending_revision } : {}) };
    if (path === "question card") await service.outcomes.answer(sent.work.work_id, { ...target, text: answer });
    else {
      const control = adapter.control.bind(adapter);
      let accepted = false, attempts = 0;
      const send = { work_id: sent.work.work_id, text: answer, request_id: "req-compose-answer", submission_id: "answer-123",
        target: "answer" as const, answer_to: { ...target, pending_revision: question.pending_revision! } };
      t.mock.method(adapter, "control", async (...args: Parameters<typeof control>) => {
        if (args[1].kind !== "answer") return control(...args);
        if (++attempts === 1) throw new ActionError("agent.answer_invalid", "Question rejected this answer");
        await control(...args);
        accepted = true;
      });
      await assert.rejects(service.send(send, { project_ref: project }), { code: "agent.answer_invalid" });
      assert.equal(store.requests.read("web-user", send.request_id).state, "not-sent");
      if (path === "composer disconnected") {
        const page = new AbortController();
        const current = () => { if (accepted) page.abort(); page.signal.throwIfAborted(); return true; };
        await assert.rejects(service.send(send, { project_ref: project, assertBeforeStart: current }, undefined, current), { name: "AbortError" });
      } else {
        await assert.rejects(service.send(send, { project_ref: project, assertBeforeStart() {
          if (accepted) throw new ActionError("assistant.cancelled", "Page closed after answering");
        } }), { code: "assistant.pending_request" });
      }
      const receipt = store.requests.read("web-user", send.request_id);
      assert.equal(receipt.state, "sent");
      assert.equal(receipt.result.outcome, "answered");
      assert.equal(receipt.result.submission_id, send.submission_id);
      assert.equal(store.get("web-user", sent.work.work_id).continuation_hold, undefined, "an accepted answer cannot leave a paused work");
      const replay = await service.send(send, { project_ref: project });
      assert.equal(replay.outcome, "repeated");
      assert.equal(replay.run_id, round.run_id);
      assert.equal(attempts, 2, "replaying an accepted answer after the page closes cannot submit a third time");
    }
    const reviewing = await until(async () => { const view = await service.read(sent.work.work_id); return view.reviews.length ? view : undefined; }, "review");
    const results = requests[1].messages.flatMap((message: any) => message.content).filter((part: any) => part.type === "tool_result");
    assert.ok(results.some((part: any) => JSON.parse(part.content).value === answer), "the model in the original round receives the entire answer");
    assert.equal(reviewing.rounds[0]!.activity.find(item => item.verb === "ask")?.answer, answer, "the live receipt preserves the whole answer");
    const review = reviewing.reviews[0]!;
    await service.outcomes.decide(sent.work.work_id, { review_id: review.review_id, version: review.version, decision: "reject" });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "completion");
    assert.deepEqual(written, [], "a rejection is not an approval: nothing was written");
    const reopened = await service.read(sent.work.work_id);
    assert.equal(reopened.rounds[0]!.activity.find(item => item.verb === "ask")?.answer, answer, "the saved receipt preserves the whole answer");

    const before = requests.length;
    await assert.rejects(service.outcomes.answer(sent.work.work_id, { run_id: round.run_id, pending_id: question.pending_id, text: "三段" }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.stale" && error.kind === "conflict");
    await assert.rejects(service.outcomes.decide(sent.work.work_id, { review_id: review.review_id, version: review.version, decision: "approve" }), { code: "agent.review_already_decided" });
    assert.equal(requests.length, before, "a late answer or approval starts no model call");
    assert.deepEqual(written, [], "and revives no old action");

    const other = await service.send({ text: "另一件事", request_id: "req-answers-2" }, { project_ref: project });
    await assert.rejects(service.outcomes.answer(other.work.work_id, { run_id: round.run_id, pending_id: question.pending_id, text: "两段" }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.scope" && error.kind === "forbidden", "an answer from another work is refused");
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("an answered question shows what was asked and what the person answered, whether written or picked", () => {
  const state = emptyPrologueStreamState();
  function ask(id: string, why: string, result?: unknown) {
    applyRunEvent(state, { type: "tool-call", call: { id, name: "ask-user", input: { why, questions: [] } } }, null);
    if (result) applyRunEvent(state, { type: "tool-result", callId: id, name: "ask-user", text: JSON.stringify(result), outcome: "returned" }, null);
  }
  ask("q1", "截止日期定在哪天？", { kind: "text", value: "下周一" });
  ask("q2", "放在哪里？", { kind: "questionnaire", picked: [
    { question: 0, labels: ["本项目", "资料库"] }, { question: 1, labels: [], other: "等我回来再定" },
    { question: 2, type: "number", value: 0 }, { question: 3, type: "text", value: "  不变\n下一行" },
    { question: 4, type: "reference", value: [{ kind: "project", id: "p-1", label: "预算" }] },
  ] });
  ask("q3", "还要补充什么？");
  const [written, picked, open] = presentActivity(state.activity, undefined);
  assert.deepEqual([written!.verb, written!.target, written!.answer], ["ask", "截止日期定在哪天？", "下周一"]);
  assert.equal(picked!.answer, "本项目、资料库\n等我回来再定\n0\n  不变\n下一行\n预算");
  assert.equal(open!.answer, undefined, "not answered yet");
  // Decision 91: what the person answered is shown back whole, however long (a page may fold it, never cut it).
  const long = "第一行 🟢 答复\n".repeat(6_000);
  ask("q4", "细节？", { kind: "text", value: long });
  const receipt = state.activity.at(-1)!;
  assert.equal(receipt.output?.length, 16_384, "the diagnostic copy is bounded by L5-16");
  assert.equal(receipt.output_truncated, true);
  const [whole] = presentActivity([receipt], undefined);
  assert.equal(whole!.answer, long);
});

test("stopOriginalRun holds the ending barrier past 50ms for running rounds and rejects when no terminal event arrives", async () => {
  const run = { session_id: "s-stop", run_id: "r-stop" };
  const control = { beforeEffect: async () => {}, assertCurrent() {} };
  const listeners = new Set<(view: { phase: string; ended_at: string | null }) => void>();
  let phase: "running" | "stopped" = "running";
  let endedAt: string | null = null;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  const adapter = {
    read: async () => ({ ref: run, phase, ended_at: endedAt }),
    observe: (_ref: unknown, listener: (view: { phase: string; ended_at: string | null }) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    control: async () => {
      stopTimer = setTimeout(() => {
        phase = "stopped";
        endedAt = new Date().toISOString();
        for (const listener of listeners) listener({ phase, ended_at: endedAt });
      }, 150);
    },
  };
  const startedAt = Date.now();
  await stopOriginalRun(adapter as never, run, control, 2_000);
  const elapsed = Date.now() - startedAt;
  assert.equal(phase, "stopped", "stopOriginalRun only resolves after the run reaches a terminal phase");
  assert.ok(elapsed >= 120, `expected stopOriginalRun to wait for real stop (~150ms), not resolve at 50ms (got ${elapsed}ms)`);
  clearTimeout(stopTimer);

  // If the run never settles within timeoutMs, stopOriginalRun must reject rather than falsely resolve.
  phase = "running";
  endedAt = null;
  const hungAdapter = {
    read: async () => ({ ref: run, phase, ended_at: endedAt }),
    observe: () => () => {},
    control: async () => {},
  };
  await assert.rejects(
    stopOriginalRun(hungAdapter as never, run, control, 120),
    (error: unknown) => error instanceof ActionError && error.code === "assistant.state",
    "a running round that never settles must reject stopOriginalRun",
  );
});

test("stopOriginalRunWithSettlement guarantees exact-once handoff across post-timeout read races and read failures", async () => {
  const run = { session_id: "s-race", run_id: "r-race" };
  const control = { beforeEffect: async () => {}, assertCurrent() {} };

  // Case 1: terminal event arrives while the post-timeout adapter.read(run) is pending -> must return true, call onSettled 0 times, and unsubscribe.
  {
    let reads = 0;
    let unsubscribed = 0;
    let onSettledCalls = 0;
    const listeners = new Set<(view: { phase: string; ended_at: string | null }) => void>();
    const thirdReadEntered = Promise.withResolvers<void>();
    const releaseThirdRead = Promise.withResolvers<void>();
    const adapter = {
      read: async () => {
        reads += 1;
        if (reads <= 2) return { ref: run, phase: "running", ended_at: null };
        thirdReadEntered.resolve();
        await releaseThirdRead.promise;
        return { ref: run, phase: "stopped", ended_at: new Date().toISOString() };
      },
      observe: (_ref: unknown, listener: (view: { phase: string; ended_at: string | null }) => void) => {
        listeners.add(listener);
        return () => {
          if (listeners.delete(listener)) unsubscribed += 1;
        };
      },
      control: async () => {},
    };
    const stopping = stopOriginalRunWithSettlement(adapter as never, run, control, {
      deferRunningSettlement: true,
      runningWaitMs: 20,
      onSettled: () => { onSettledCalls += 1; },
    });
    await thirdReadEntered.promise;
    for (const listener of [...listeners]) listener({ phase: "stopped", ended_at: new Date().toISOString() });
    releaseThirdRead.resolve();
    const settled = await stopping;
    assert.equal(settled, true, "event during pending post-timeout read resolves synchronously as settled");
    assert.equal(onSettledCalls, 0, "onSettled must never fire when returning settled=true");
    assert.equal(unsubscribed, 1, "observer is unsubscribed exactly once");
  }

  // Case 2: post-timeout adapter.read(run) throws -> must reject, unsubscribe observer, and never invoke onSettled.
  {
    let reads = 0;
    let unsubscribed = 0;
    let onSettledCalls = 0;
    const listeners = new Set<(view: { phase: string; ended_at: string | null }) => void>();
    const adapter = {
      read: async () => {
        reads += 1;
        if (reads <= 2) return { ref: run, phase: "running", ended_at: null };
        throw new Error("read failed after timeout");
      },
      observe: (_ref: unknown, listener: (view: { phase: string; ended_at: string | null }) => void) => {
        listeners.add(listener);
        return () => {
          if (listeners.delete(listener)) unsubscribed += 1;
        };
      },
      control: async () => {},
    };
    await assert.rejects(
      stopOriginalRunWithSettlement(adapter as never, run, control, {
        deferRunningSettlement: true,
        runningWaitMs: 20,
        onSettled: () => { onSettledCalls += 1; },
      }),
      /read failed after timeout/,
    );
    assert.equal(unsubscribed, 1, "observer is unsubscribed on post-timeout read error");
    for (const listener of [...listeners]) listener({ phase: "stopped", ended_at: new Date().toISOString() });
    assert.equal(onSettledCalls, 0, "onSettled never fires after rejected call");
  }

  // Case 3: run stays running past post-timeout read -> returns false, keeps observer attached, and invokes onSettled once on terminal event.
  {
    let unsubscribed = 0;
    let onSettledCalls = 0;
    const listeners = new Set<(view: { phase: string; ended_at: string | null }) => void>();
    const adapter = {
      read: async () => ({ ref: run, phase: "running", ended_at: null }),
      observe: (_ref: unknown, listener: (view: { phase: string; ended_at: string | null }) => void) => {
        listeners.add(listener);
        return () => {
          if (listeners.delete(listener)) unsubscribed += 1;
        };
      },
      control: async () => {},
    };
    const settled = await stopOriginalRunWithSettlement(adapter as never, run, control, {
      deferRunningSettlement: true,
      runningWaitMs: 20,
      onSettled: () => { onSettledCalls += 1; },
    });
    assert.equal(settled, false);
    assert.equal(listeners.size, 1, "observer stays attached after handoff");
    assert.equal(onSettledCalls, 0);
    for (const listener of [...listeners]) listener({ phase: "stopped", ended_at: new Date().toISOString() });
    assert.equal(onSettledCalls, 1, "onSettled fires exactly once when deferred run settles");
    assert.equal(unsubscribed, 1, "observer self-unsubscribes after deferred settlement");
  }

  // Case 4 (CORE-02): onDispose detaches a handed-off observer cleanly when a subsequent step fails.
  {
    let unsubscribed = 0;
    let onSettledCalls = 0;
    let dispose: (() => void) | undefined;
    const listeners = new Set<(view: { phase: string; ended_at: string | null }) => void>();
    const adapter = {
      read: async () => ({ ref: run, phase: "running", ended_at: null }),
      observe: (_ref: unknown, listener: (view: { phase: string; ended_at: string | null }) => void) => {
        listeners.add(listener);
        return () => {
          if (listeners.delete(listener)) unsubscribed += 1;
        };
      },
      control: async () => {},
    };
    const settled = await stopOriginalRunWithSettlement(adapter as never, run, control, {
      deferRunningSettlement: true,
      runningWaitMs: 20,
      onSettled: () => { onSettledCalls += 1; },
      onDispose: fn => { dispose = fn; },
    });
    assert.equal(settled, false);
    assert.ok(dispose, "onDispose registered on handoff");
    dispose!();
    assert.equal(unsubscribed, 1, "observer detached immediately by onDispose");
    for (const listener of [...listeners]) listener({ phase: "stopped", ended_at: new Date().toISOString() });
    assert.equal(onSettledCalls, 0, "disposed observer never triggers onSettled");
  }
});

test("S-partition-isolation AP-02 AssistantService rejects personal objects for project work while accepting personal objects for personal work", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const projectWork = store.create({
    actor_id: "web-user", title: "Project", scope: "proj-a",
    project_ref: { project_id: "proj-a", storage_key: "memory:proj-a" }, origin: null,
  });
  const personalWork = store.create({ actor_id: "web-user", title: "Personal", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  store.relations.link({ work_id: projectWork.work_id, project_id: "proj-a" }, "origin", { kind: "todo_item", id: "t1", revision: "1" }, "test");
  store.relations.link({ work_id: personalWork.work_id, project_id: PERSONAL_SPACE_PROJECT_ID }, "origin", { kind: "todo_item", id: "t1", revision: "1" }, "test");

  let returnedProjectId: string | null | undefined = "personal";
  const readerView = {
    capability_id: "todo.read", 
    provider: { provider_id: "todo", title: "Todo", kind: "plugin" as const },
    availability: { available: true as const },
    action: {
      title: "Read todo", description: "Read todo", scope: "project" as const, kind: "query" as const, effect: "read" as const,
      permissions: [], audiences: ["user" as const], subject_kinds: ["todo_item"],
      input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE,
      input_schema: { type: "object" }, output_schema: { type: "object" },
    },
  };
  const service = new AssistantService(store, {
    personalSpace,
    pages: async () => ["home"],
    host: async () => { throw new Error("unused"); },
    authority: async () => { throw new Error("unused"); },
    projectTitle: async () => null,
    scopeActions: async () => ({
      discover: async () => [readerView],
      invoke: async () => ({
        subject: { kind: "todo_item", id: "t1" }, revision: "1", title: "Todo", content: "", truncated: false,
        ...(returnedProjectId !== undefined ? { project_id: returnedProjectId } : {}),
      }),
    }) as never,
  }, "web-user");
  try {
    const stateOf = async (work: typeof projectWork, projectId: string | null | undefined) => {
      returnedProjectId = projectId;
      const objects = await service.reads.workObjects(work);
      assert.equal(objects.length, 1);
      return objects[0]!.state;
    };
    assert.equal(await stateOf(projectWork, "personal"), "moved", "project work must reject personal-partition objects");
    assert.equal(await stateOf(projectWork, "proj-b"), "moved", "project work must reject another project's objects");
    assert.equal(await stateOf(projectWork, "proj-a"), "current", "project work accepts its own project's objects");
    assert.equal(await stateOf(projectWork, null), "current", "unscoped home objects are not treated as elsewhere");
    assert.equal(await stateOf(personalWork, "personal"), "current", "personal work accepts personal-partition objects");
    assert.equal(await stateOf(personalWork, "proj-a"), "moved", "personal work rejects project objects");
    assert.equal(await stateOf(personalWork, null), "current");
  } finally {
    service.continuations.close();
  }
});

test("CORE-02 AssistantService.control deferred stop settles remaining child delegations even when parent assertCurrent fails", async () => {
  const now = new Date().toISOString();
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const createdParent = store.create({ actor_id: "web-user", title: "Parent", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const parent = store.update("web-user", createdParent.work_id, null, { taskboard_id: "g-core02", session_id: "s-parent" }, false);
  store.addRound(parent.work_id, { run_id: "r-parent", text: "go", materials: [], context: null, started_at: now });
  const createdChild1 = store.create({
    actor_id: "web-user", title: "Child 1", scope: personalPartition.project_id, project_ref: personalPartition, origin: null,
    delegated_by: { taskboard_id: "g-core02", node_id: "n-1", title: "Parent", acceptance: "done" },
  });
  const child1 = store.update("web-user", createdChild1.work_id, null, { session_id: "s-child1" }, false);
  store.addRound(child1.work_id, { run_id: "r-child1", text: "sub1", materials: [], context: null, started_at: now });
  const createdChild2 = store.create({
    actor_id: "web-user", title: "Child 2", scope: personalPartition.project_id, project_ref: personalPartition, origin: null,
    delegated_by: { taskboard_id: "g-core02", node_id: "n-2", title: "Parent", acceptance: "done" },
  });
  const child2 = store.update("web-user", createdChild2.work_id, null, { session_id: "s-child2" }, false);
  store.addRound(child2.work_id, { run_id: "r-child2", text: "sub2", materials: [], context: null, started_at: now });

  const listeners = new Set<(view: { phase: string; ended_at: string | null }) => void>();
  let parentStopped = false;
  const finished: string[] = [];
  let parentRejected = false;
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  host.register({
    descriptor: { runtime_id: "prologue", title: "Prologue", capabilities: { pause: true, stop: true, cancel: true, steer: true } },
    openSession: async () => { throw new Error("unused"); },
    start: async () => { throw new Error("unused"); },
    read: async (ref: { session_id: string; run_id: string }) => ({
      ref,
      phase: ref.run_id === "r-parent" && !parentStopped ? "running" : "stopped",
      turns: [], activity: [], awaiting_input: [], command_outputs: [],
      usage: { tokens: { input: 0, output: 0, cached_input: 0, cache_creation: 0 } },
      frozen: { title: "t", role_id: "assistant", directory: null },
      started_at: now,
      ended_at: ref.run_id === "r-parent" && !parentStopped ? null : now,
    }),
    readSession: async (ref: { session_id: string }) => {
      const runId = ref.session_id === "s-parent" ? "r-parent" : ref.session_id === "s-child1" ? "r-child1" : "r-child2";
      const runRef = { session_id: ref.session_id, run_id: runId };
      const running = runId === "r-parent" && !parentStopped;
      return {
        ref, title: "t", owner: { project_id: "home", plugin_id: "assistant" },
        runs: [runRef],
        latest_run: {
          ref: runRef,
          phase: running ? "running" : "stopped",
          turns: [], activity: [], awaiting_input: [], command_outputs: [],
          usage: { tokens: { input: 0, output: 0, cached_input: 0, cache_creation: 0 } },
          frozen: { title: "t", role_id: "assistant", directory: null },
          started_at: now,
          ended_at: running ? null : now,
        },
      };
    },
    observe: (_ref: unknown, listener: (view: { phase: string; ended_at: string | null }) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    control: async () => {},
    collaboration: {
      read: async () => [],
      boards: {
        hold: async () => {},
        read: async () => [],
        onReady: () => () => {},
      },
    },
    delegations: {
      read: async () => null,
      beginEnd: async (subject: { work: { id: string } }) => ({ epoch: `ep-${subject.work.id}` }),
      finishEnd: async (subject: { work: { id: string } }, _epoch: string, control: { beforeEffect(): Promise<void>; assertCurrent(): void }) => {
        try {
          await control.beforeEffect();
          control.assertCurrent();
        } catch (error) {
          if (subject.work.id === parent.work_id) parentRejected = true;
          throw error;
        }
        finished.push(subject.work.id);
      },
    },
    close: async () => {},
  } as never);

  const service = new AssistantService(store, {
    personalSpace,
    pages: async () => ["home"], host: async () => host,
    authority: async () => { throw new Error("unused"); }, projectTitle: async () => null,
  }, "web-user");
  try {
    await service.control(parent.work_id, { kind: "stop" });
    assert.equal(listeners.size, 1, "parent running stop handed off to deferred settlement observer");
    assert.deepEqual(finished, [], "finishEnd waits until deferred run settles");
    // Mutate parent work before deferred settlement fires so parent's assistantEndControl throws.
    store.update("web-user", parent.work_id, null, {
      delegated_by: { taskboard_id: "mutated", node_id: "n-mut", title: "Mutated", acceptance: "x" },
    }, false);
    parentStopped = true;
    for (const listener of [...listeners]) listener({ phase: "stopped", ended_at: now });
    await until(() => finished.length === 2, "child delegations finishEnd");
    assert.equal(parentRejected, true, "parent end control rejected after mutation");
    assert.deepEqual(finished.sort(), [child1.work_id, child2.work_id].sort(), "both child delegations still complete finishEnd despite parent failure");
  } finally {
    service.continuations.close();
  }
});

test("AssistantOutcomes.decide surfaces delivery_error instead of returning 200 or sending a false rejection steer", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const run = { session_id: "session-deliv", run_id: "run-deliv" };
  const steers: string[] = [];
  host.register({
    descriptor: { runtime_id: "prologue", title: "Prologue", capabilities: { pause: true, stop: true, cancel: true, steer: true } },
    openSession: async () => ({ ref: { session_id: run.session_id }, title: "t", owner: { project_id: "home", plugin_id: "assistant" }, runs: [run] }),
    start: async () => { throw new Error("unused"); },
    read: async () => ({ ref: run, phase: "awaiting-review", turns: [], activity: [], awaiting_input: [], command_outputs: [], usage: { tokens: { input: 0, output: 0, cached_input: 0, cache_creation: 0 } }, frozen: { title: "t", role_id: "assistant", directory: null }, started_at: new Date().toISOString(), ended_at: null }),
    observe: () => () => {},
    control: async () => {},
    inputs: { send: async (_ref: unknown, input: { text: string }) => { steers.push(input.text); return { input_id: "i-1", accepted_at: new Date().toISOString() }; } },
    close: async () => {},
  } as never);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const created = store.create({ actor_id: "web-user", title: "Deliv", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const work = store.update("web-user", created.work_id, null, { session_id: run.session_id }, false);
  store.addRound(work.work_id, { run_id: run.run_id, text: "do", materials: [], context: null, started_at: new Date().toISOString() });
  const review = queue.request({
    review_id: "rev-deliv",
    reference: { owner: { kind: "agent-review", project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: "assistant", install_id: "assistant" }, id: "rev-deliv", version: "v1" },
    project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: "assistant", kind: "text-edit", run,
    requested_at: new Date().toISOString(),
    document: { kind: "text-edit", target_path: "a.md", exists: true, before_text: "a", after_text: "b" },
  });
  queue.registerDecisionHandler(review.review_id, async (_input, commit) => {
    await commit();
    return queue.deliveryFailed(review.review_id, "执行方连接中断");
  });
  const service = new AssistantService(store, {
    personalSpace,
    pages: async () => ["home"], host: async () => host,
    authority: async () => { throw new Error("unused"); }, projectTitle: async () => null,
  }, "web-user");
  try {
    await assert.rejects(
      service.outcomes.decide(work.work_id, { review_id: review.review_id, version: "v1", decision: "reject", note: "别改" }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.state" && error.text_key === "workbench.assistant.error.decision-undelivered",
    );
    assert.deepEqual(steers, [], "delivery_error must not emit a false rejection steer");
  } finally {
    service.continuations.close();
  }
});

import { toldNow } from "./fixtures/told-now.js";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { handoffFacts, openSteps, selectHandoff } from "../apps/local-host/dist/assistant/assistant-handoff.js";
import { assistantGateway } from "./fixtures/assistant-gateway.js";
import { holdRoundFolder } from "../apps/local-host/dist/assistant/assistant-service-shared.js";
import { ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { mkdtemp, realpath, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { applyRunEvent, emptyPrologueStreamState } from "@molis-ai/molis-work-service-agent-host/testing";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { ActionError, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, type ActionDefinition, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homePrompts, assistantRoundActions, AssistantStore, LocalHost, stopOriginalRun, stopOriginalRunWithSettlement } from "@molis-ai/molis-work-app-local-host/testing";
import { HostAssistantService as AssistantService } from "../apps/local-host/dist/assistant/assistant-host-service.js";
import { presentActivity } from "../apps/local-host/dist/assistant/assistant-service.js";
import { reviewWordsText } from "../apps/local-host/dist/assistant/assistant-present.js";
import { createQuestionDrafts } from "../apps/local-host/dist/assistant/assistant-store.js";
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
for (const path of ["question card", "chat pending receipt", "chat disconnected"] as const) test(`${path}: an answer continues its own question; a rejection stays a rejection; a late or misplaced answer or approval starts nothing`, { timeout: 60_000 }, async t => {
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
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目" }, "web-user");
  try {
    const sent = await service.send({ text: "帮我写一条笔记", request_id: "req-answers-1" }, { project_ref: project });
    const asking = await until(async () => { const view = await service.read(sent.work.work_id); return view.work.state === "waiting-input" ? view : undefined; }, "question");
    const round = asking.rounds[0]!, question = round.awaiting_input[0]!;
    const drafts = createQuestionDrafts(store, "web-user");
    drafts.save(sent.work.work_id, question.pending_id, { text: answer });
    assert.ok(drafts.read(sent.work.work_id)[question.pending_id]?.text === answer, "the long draft is saved whole");
    const target = { run_id: round.run_id, pending_id: question.pending_id, ...(question.pending_revision !== undefined ? { pending_revision: question.pending_revision } : {}) };
    if (path !== "question card") {
      const deliver = adapter.inputs!.send.bind(adapter.inputs!);
      let attempts = 0, accepted = false;
      const send = { work_id: sent.work.work_id, text: "保留我原来的语气", request_id: "req-chat", submission_id: "chat-123", steer_run_id: round.run_id };
      const mixed = { ...send, target: "answer", answer_to: target };
      await assert.rejects(service.send(mixed, { project_ref: project }), { code: "assistant.invalid" });
      assert.equal(store.requests.read("web-user", send.request_id).state, "not-sent");
      t.mock.method(adapter.inputs!, "send", async (...args: Parameters<typeof deliver>) => {
        attempts++;
        const receipt = await deliver(...args);
        accepted = true;
        return receipt;
      });
      if (path === "chat disconnected") {
        const page = new AbortController();
        const current = () => { if (accepted) page.abort(); page.signal.throwIfAborted(); return true; };
        await assert.rejects(service.send(send, { project_ref: project, assertBeforeStart: current }, undefined, current), { name: "AbortError" });
      } else {
        await assert.rejects(service.send(send, { project_ref: project, assertBeforeStart() {
          if (accepted) throw new ActionError("assistant.cancelled", "Page closed after sending", { text_key: "" });
        } }), { code: "assistant.pending_request" });
      }
      const receipt = store.requests.read("web-user", send.request_id);
      assert.equal(receipt.state, "sent");
      assert.equal(receipt.result.outcome, "steered");
      assert.equal(receipt.result.submission_id, send.submission_id);
      assert.equal(store.get("web-user", sent.work.work_id).continuation_hold, undefined);
      const replay = await service.send(send, { project_ref: project });
      assert.equal(replay.outcome, "repeated");
      assert.equal(replay.run_id, round.run_id);
      assert.equal(attempts, 1, "recovering a receipt cannot send a duplicate");
      const pending = (await service.read(sent.work.work_id)).rounds[0]!;
      assert.equal(pending.phase, "awaiting-input");
      assert.equal(pending.awaiting_input[0]?.pending_id, question.pending_id);
      assert.equal(pending.turns.find(turn => turn.steer)?.text, send.text);
      assert.equal(drafts.read(sent.work.work_id)[question.pending_id]?.text, answer);
      assert.equal(requests.length, 1, "a message does not resume the unanswered question");
    }
    await service.outcomes.answer(sent.work.work_id, { ...target, text: answer });
    const reviewing = await until(async () => { const view = await service.read(sent.work.work_id); return view.reviews.length ? view : undefined; }, "review");
    const results = requests[1].messages.flatMap((message: any) => message.content).filter((part: any) => part.type === "tool_result");
    assert.ok(results.some((part: any) => JSON.parse(part.content).value === answer), "the model in the original round receives the entire answer");
    assert.equal(reviewing.rounds[0]!.activity.find(item => item.verb === "ask")?.answer, answer, "the live receipt preserves the whole answer");
    const review = reviewing.reviews[0]!;
    await service.outcomes.decide(sent.work.work_id, { review_id: review.review_id, version: review.version, decision: "reject" });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "completion");
    assert.deepEqual(written, [], "a rejection is not an approval: nothing was written");
    const settled = store.pathSince("web-user", "2000-01-01T00:00:00.000Z").map(({ note }) => note);
    assert.deepEqual(settled.map(note => [note.by, typeof note.text === "string" ? note.text : reviewWordsText(note.text), note.said, note.decision]).sort((a, b) => Number(!!a[3]) - Number(!!b[3])),
      [["person", question.prompt, [answer], undefined], ["person", review.summary, undefined, "reject"]], "the person's line keeps what they answered and turned down, once each");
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
  const [written, picked, open] = presentActivity(state.activity);
  assert.deepEqual([written!.verb, written!.target, written!.answer], ["ask", "截止日期定在哪天？", "下周一"]);
  assert.equal(picked!.answer, "本项目、资料库\n等我回来再定\n0\n  不变\n下一行\n预算");
  assert.equal(open!.answer, undefined, "not answered yet");
  // Decision 91: what the person answered is shown back whole, however long (a page may fold it, never cut it).
  const long = "第一行 🟢 答复\n".repeat(6_000);
  ask("q4", "细节？", { kind: "text", value: long });
  const receipt = state.activity.at(-1)!;
  assert.equal(receipt.output?.length, 16_384, "the diagnostic copy is bounded by L5-16");
  assert.equal(receipt.output_truncated, true);
  const [whole] = presentActivity([receipt]);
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
        handouts: { load: async () => {}, of: () => [] },
        hold: async () => {},
        read: async () => [],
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
    host: async () => host,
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
    return queue.deliveryFailed(review.review_id, { code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.delivery-unknown" });
  });
  const service = new AssistantService(store, {
    personalSpace,
    host: async () => host,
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

async function assistantJourney(t: import("node:test").TestContext, script: Array<() => Response | Promise<Response>>, requests: any[] = [], inDefault = false) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-folder-")));
  const root = join(home, "Venue");
  await mkdir(root);
  await writeFile(join(root, "seats.txt"), "available-seat-83");
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    requests.push(body);
    return (script[requests.length - 1] ?? (() => reply(undefined, "再说一次。")))();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ questionTypes: ["text", "choice"], permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-folder-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:")), gone = new Set<string>();
  const defaultFolder = (partition: string) => { const held = holdRoundFolder(() => [{ workspace_id: "own", name: "Own", access: "read_write", canonical_path: root }], partition, "own"); return { ...held, folder: { ...held.folder, default: true as const } }; };
  const service = new AssistantService(store, { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目",
    ...(inDefault ? { defaultFolder, chosenFolder: (partition: string, id: string) => gone.has(id) ? undefined : holdRoundFolder(() => [{ workspace_id: id, name: "Venue", access: "read", canonical_path: root }], partition, id) } : {}) }, "web-user");
  const completed = (id: string) => until(async () => {
    const view = await service.read(id);
    if (view.work.state === "failed") throw new Error(JSON.stringify(view.problem ?? view.rounds.at(-1)?.stop_reason));
    return view.work.state === "completed" ? view : undefined;
  }, "completion");
  t.after(async () => { service.close(); service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  return { service, store, queue, adapter, root, project, requests, completed, gone };
}

test("a person brings a project folder by Send or by answering ask-user, and what they say next does not carry it on", { timeout: 60_000 }, async t => {
  const read = () => reply({ name: "read", input: { path: "seats.txt" } });
  const done = () => reply(undefined, "已核对。");
  const script = [read, done, done, () => reply({ name: "ask-user", input: { why: "需要核对座位", questions: [
    { id: "project-folder", type: "text", required: false, prompt: "从哪个文件夹读取？" }] } }), done, read, done];
  const { service, root, project, requests, completed } = await assistantJourney(t, script);
  const caller = { project_ref: project, holdFolder: (partition: string, id: string) => holdRoundFolder(p => p === project.project_id ?
    [{ workspace_id: "venue", name: "Venue", access: "read", canonical_path: root }] : [], partition, id) };
  const text = "核对  场次 🟢";
  function send(request_id: string, workspace_id: string) {
    return service.send({ text, request_id, workspace_id }, { ...caller, original_input: {
      input_id: request_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } });
  }
  await assert.rejects(send("req-folder-1", "other-project"), { code: "assistant.scope" });
  await assert.rejects(service.send({ text, workspace_id: "venue", request_id: "req-folder-page", written_by: "page" }, caller), { code: "assistant.scope" });
  assert.equal(requests.length, 0);
  const sent = await send("req-folder-2", "venue"), id = sent.work.work_id;
  const first = await completed(id);
  assert.equal(first.rounds[0]?.folder?.access, "read");
  assert.ok(JSON.stringify(requests[1].messages).includes("available-seat-83"));
  await service.send({ work_id: id, text: "下一轮", request_id: "req-folder-3" }, caller);
  const next = await completed(id);
  assert.equal(next.rounds.at(-1)?.folder, undefined);
  assert.equal(requests[2].tools.some((tool: { name: string }) => tool.name === "read"), false);
  const ask = await service.send({ text, request_id: "req-folder-4" }, caller);
  const round = await until(async () => {
    const view = await service.read(ask.work.work_id);
    if (view.work.state === "completed" || view.work.state === "failed") throw new Error("Folder question was not accepted by the runtime");
    return view.work.state === "waiting-input" ? view.rounds[0] : undefined;
  }, "folder question");
  const [question] = round.awaiting_input;
  const answer = { run_id: round.run_id, pending_id: question!.pending_id, pending_revision: question!.pending_revision };
  // A message cannot answer the folder chooser, even with the correct question identity.
  service.saveDraft(ask.work.work_id, "Venue");
  const invalid = { work_id: ask.work.work_id, request_id: "req-folder-text", text: "Venue", target: "answer", answer_to: answer };
  await assert.rejects(service.send(invalid, caller), { code: "assistant.invalid" });
  const waiting = (await service.read(ask.work.work_id)).work;
  assert.equal(waiting.state, "waiting-input", "a rejected answer cannot pause the pending question");
  assert.equal(waiting.draft, "Venue", "the unsent words remain a draft");
  await assert.rejects(service.outcomes.answer(ask.work.work_id, { ...answer, workspace_id: "unlinked" }, caller), { code: "assistant.scope" });
  await service.outcomes.answer(ask.work.work_id, { ...answer, workspace_id: "venue" }, caller);
  const result = await until(async () => {
    const view = await service.read(ask.work.work_id);
    return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined;
  }, "folder continuation");
  assert.equal(result.rounds.at(-1)?.folder?.name, "Venue");
  const preview = await service.handoff.preview(ask.work.work_id, project.project_id);
  assert.ok(!preview.facts.some(fact => fact.text.includes("Venue")), "a folder choice is not a decision for the successor");
  assert.ok(JSON.stringify(requests[6].messages).includes("available-seat-83"));
  await assert.rejects(service.outcomes.answer(ask.work.work_id, { ...answer, workspace_id: "venue" }, caller), { code: "assistant.stale" });
});

test("the default folder is for what the person sends, and what the Host goes on with stays where it was, a chosen folder included, until they speak again; a page's words and a report take none", { timeout: 60_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  t.after(() => gate.resolve());
  const { service, store, root, project, completed, gone } = await assistantJourney(t, [async () => { await gate.promise; return reply(undefined, "好的。"); }], [], true);
  const caller = { project_ref: project, holdFolder: (partition: string, id: string) => holdRoundFolder(() => [{ workspace_id: "venue", name: "Venue", access: "read", canonical_path: root }], partition, id) };
  const send = (request_id: string, more: { workspace_id?: string; work_id?: string } = {}) => service.send({ text: "搭好页面", request_id, ...more }, { ...caller, original_input: {
    input_id: request_id, text: "搭好页面", written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } });
  const goesOn = async (id: string, report_only?: true) => {
    await service.dispatcher.dispatch(store.get("web-user", id), "", [], null, "host", undefined, undefined, undefined, { byHost: true, ...(report_only ? { report_only, event: { source: "report", tasks: [] } } : { event: { source: "handback", results: ["好了"], pending: 0 } }) });
    return (await completed(id)).rounds.at(-1)?.folder;
  };
  const own = { workspace_id: "own", name: "Own", access: "read_write", default: true };
  const begun = await send("req-own-1"), mine = begun.work.work_id;
  const more = await send("req-own-more", { work_id: mine });
  assert.deepEqual([more.run_id, more.outcome === "started"], [begun.run_id, false], "more words while it runs join that round, folder or not");
  gate.resolve();
  assert.deepEqual([(await completed(mine)).rounds[0]?.folder, await goesOn(mine)], [own, own]);
  const chosen = (await send("req-own-2", { workspace_id: "venue" })).work.work_id;
  assert.deepEqual([(await completed(chosen)).rounds[0]?.folder?.workspace_id, await goesOn(chosen), await goesOn(chosen)].map(folder => typeof folder === "object" ? folder.workspace_id : folder), ["venue", "venue", "venue"]);
  // Gone for one round, it is not worked around; back again, the next one is in it.
  gone.add("venue"); assert.equal(await goesOn(chosen), undefined);
  gone.clear(); assert.equal((await goesOn(chosen))?.workspace_id, "venue");
  await send("req-own-3", { work_id: chosen });
  assert.deepEqual((await completed(chosen)).rounds.at(-1)?.folder, { ...own, before: "Venue" });
  const page = (await service.send({ text: "搭好页面", request_id: "req-own-4", written_by: "page" }, { project_ref: project })).work.work_id;
  assert.deepEqual([(await completed(page)).rounds[0]?.folder, await goesOn(page)], [undefined, undefined]);
  const report = store.create({ actor_id: "web-user", title: "任务结束", scope: project.project_id, origin: null, project_ref: project }).work_id;
  assert.equal(await goesOn(report, true), undefined);
});

test("a folder answer returns before completion and another question leaves the folder unused", { timeout: 30_000 }, async t => {
  const gate = Promise.withResolvers<Response>();
  t.after(() => gate.resolve(reply()));
  const { service, store, root, project, requests } = await assistantJourney(t, [
    () => reply({ name: "ask-user", input: { why: "Check seats", questions: [
      { id: "project-folder", type: "text", required: false, prompt: "Which folder?" }] } }),
    () => gate.promise,
  ]);
  const caller = { project_ref: project, holdFolder: (partition: string, id: string) => holdRoundFolder(() => [
    { workspace_id: "venue", name: "Venue", access: "read_write", canonical_path: root }], partition, id) };
  const { work } = await service.send({ text: "Check seats", request_id: "seat-count" }, caller);
  const id = work.work_id;
  const waiting = await until(async () => (await service.read(id)).rounds[0]?.awaiting_input[0]);
  const accepted = await service.outcomes.answer(id, { run_id: store.rounds(id)[0]!.run_id,
    pending_id: waiting.pending_id, pending_revision: waiting.pending_revision, workspace_id: "venue" }, caller);
  assert.equal(accepted.rounds.length, 1);
  await until(() => requests[1]);
  const sent = await service.send({ work_id: id, text: "Keep the time", request_id: "keep-time" }, caller);
  assert.equal(sent.run_id, accepted.rounds[0]!.run_id);
  gate.resolve(reply({ name: "ask-user", input: { why: "Which day?" } }));
  await until(() => toldNow(store.notices).find(item => "key" in item.text && item.text.key === "workbench.assistant-notice.folder-unused"), "folder notice");
  const view = await service.read(id);
  assert.equal(view.work.state, "waiting-input");
  assert.equal(view.rounds.length, 1);
  assert.notEqual(view.rounds[0]?.awaiting_input[0]?.pending_id, waiting.pending_id);
  assert.equal(requests.length, 2);
  await service.control(id, { kind: "stop" });
});

test("the SDK successor starts with just the selected facts, and replay opens that same conversation", { timeout: 60_000 }, async t => {
  const { service, store, project, requests, completed } = await assistantJourney(t, [() => reply(undefined, "obsolete-plan-31")]);
  const caller = { project_ref: project };
  const original = "核对  场次 🟢";
  const source = (await service.send({ text: original, request_id: "handoff-source" }, caller)).work.work_id;
  await completed(source);
  await service.rename(source, "Festival programme");
  await service.dispatcher.setAskEachStep(source, true);
  const prior = await service.handoff.preview(source, project.project_id);
  await service.send({ work_id: source, text: "skip-me-52", request_id: "handoff-next" }, caller);
  const old = await completed(source);
  const control = { beforeEffect() {}, assertCurrent() {} };
  await assert.rejects(service.handoff.start(source, project.project_id, { revision: prior.revision, omit: [] }, control), { code: "assistant.stale" });
  const preview = await service.handoff.preview(source, project.project_id);
  assert.deepEqual(preview.facts.find(f => f.text === "skip-me-52"), { kind: "later", text: "skip-me-52" });
  const choice = { revision: preview.revision, omit: [preview.facts.findIndex(f => f.text === "skip-me-52")] };
  const next = await service.handoff.start(source, project.project_id, choice, control);
  assert.deepEqual(await service.handoff.start(source, project.project_id, choice, control), next);
  assert.equal(store.successor("web-user", source)?.work_id, next.work_id);
  assert.equal(store.successor("another-person", source), undefined);
  const fresh = await service.read(next.work_id);
  assert.notEqual(fresh.work.session_id, old.work.session_id);
  assert.equal(fresh.ask_each_step, true);
  assert.equal(fresh.work.title, "Festival programme");
  assert.deepEqual(fresh.handoff, [{ kind: "request", text: original }]);
  assert.equal((await service.read(source)).work.archived, true);
  await service.send({ work_id: next.work_id, text: "继续。", request_id: "handoff-continue" }, caller);
  await completed(next.work_id);
  const request = JSON.stringify(requests.at(-1));
  assert.ok(request.includes(original));
  assert.ok(!request.includes("skip-me-52"));
  assert.ok(!request.includes("obsolete-plan-31"));
});

test("handoff keeps the latest correction to each ledger input and requires only live approvals and checks", { timeout: 45_000 }, async t => {
  const gate = Promise.withResolvers<Response>();
  const f = await assistantGateway(t, [() => gate.promise]);
  t.after(async () => { gate.resolve(reply()); await f.close(); });
  const { service, project } = f;
  const { work, run_id } = await service.send({ text: "Check the programme", request_id: "check-programme" }, { project_ref: project });
  const id = work.work_id;
  let number = 0;
  const add = async (text: string, about?: string) => {
    const request_id = "supplement-" + ++number;
    await service.send({ work_id: id, text, request_id, about }, { project_ref: project, original_input: {
      input_id: request_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID } });
    return until(async () => (await service.read(id)).rounds[0]?.turns.find(turn => turn.text === text)?.steer?.id);
  };
  await until(() => f.requests.length > 0);
  const day = await add("Use Friday"), guide = await add("Edit the guide");
  await add("Use Saturday", day);
  await add("Use Sunday", day);
  await add("Only check, no edits", guide);
  const ignored = await add("Ignore the time", day);
  await service.control(id, { kind: "withdraw", run_id: run_id!, input_id: ignored });
  gate.resolve(reply({ name: "change-capability", input: { capability_id: "fixture.notes.write",
    provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "Send reminder" } } }));
  const view = await until(async () => { const live = await service.read(id); return live.reviews.length ? live : undefined; }, "live review");
  view.handoff = [{ kind: "approval", text: "Old reminder" }, { kind: "unknown", text: "Old mail" }];
  const facts = handoffFacts(view, new Set([run_id!]), ["Venue mail"], ["Edit the guide"]);
  const preview = { revision: "test", busy: false, facts };
  assert.deepEqual(facts, [
    { kind: "correction", text: "Use Sunday" }, { kind: "correction", text: "Only check, no edits" },
    { kind: "history", text: "Old reminder" }, { kind: "history", text: "Old mail" },
    { kind: "request", text: "Check the programme" }, { kind: "approval", text: view.reviews[0]!.summary }, { kind: "unknown", text: "Venue mail" },
  ]);
  for (const index of [0, 1, 5, 6]) assert.throws(() => selectHandoff(preview, { revision: "test", omit: [index] }), { code: "assistant.invalid" });
  assert.deepEqual(selectHandoff(preview, { revision: "test", omit: [2, 3, 4] }).map(f => f.kind), ["correction", "correction", "approval", "unknown"]);
  assert.deepEqual(selectHandoff(preview, { revision: "test", omit: [] }), facts);
  const sameTitle = handoffFacts(view, new Set([run_id!]), ["Venue mail", "Venue mail"], []);
  assert.deepEqual(sameTitle.filter(item => item.kind === "unknown"), [
    { kind: "unknown", text: "Venue mail" }, { kind: "unknown", text: "Venue mail" },
  ]);
  await service.control(id, { kind: "stop" });
});

test("handoff withdraws the old review without execution and a new round needs a fresh decision", { timeout: 45_000 }, async t => {
  const propose = () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write",
    provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "East gate at 18:30" } } });
  const f = await assistantGateway(t, [propose, propose, () => reply()]);
  t.after(() => f.close());
  const { service, project } = f;
  const caller = { project_ref: project };
  const control = { beforeEffect() {}, assertCurrent() {} };
  const source = (await service.send({ text: "Save East gate at 18:30", request_id: "review-before" }, caller)).work.work_id;
  const pending = (id: string) => until(async () => (await service.read(id)).reviews[0], "live review");
  const old = await pending(source);
  const preview = await service.handoff.preview(source, project.project_id);
  const at = preview.facts.findIndex(fact => fact.kind === "approval" && fact.text === old.summary);
  assert.ok(at >= 0);
  assert.equal(preview.busy, false);
  const start = (omit: number[]) => service.handoff.start(source, project.project_id, { revision: preview.revision, omit }, control);
  await assert.rejects(start([at]), { code: "assistant.invalid" });
  assert.equal((await pending(source)).review_id, old.review_id);
  // Another SDK blocker can surface after the Host delivered the refusal. Retry must retain that fact.
  t.mock.method(f.adapter.sessionLifecycle!, "handoff", async () => { throw Object.assign(new Error("busy"), { code: "SESSION_HANDOFF_BUSY" }); }, { times: 1 });
  await assert.rejects(start([]), { code: "assistant.busy" });
  assert.deepEqual(await service.handoff.preview(source, project.project_id), preview);
  const next = await start([]);
  assert.deepEqual([source, next.work_id].map(id => f.store.get("web-user", id).title_is_words), [true, true], "120-3: the words it goes by came along, and are still the person's");
  assert.deepEqual(f.store.get("web-user", next.work_id).handoff!.checks, [], "a withdrawn approval has no dispatched write to check");
  const receipt = f.queue.receipt(old.review_id)!;
  assert.equal(receipt.status, "rejected");
  assert.ok(typeof receipt.note === "string" && receipt.note.includes("交接"));
  assert.equal(receipt.effect_settled, false);
  const archived = await service.read(source);
  assert.equal(archived.work.archived, true);
  assert.equal((await service.read(next.work_id)).handoff_source, source);
  assert.deepEqual(archived.withdrawn_reviews, [{ review_id: old.review_id, version: old.version, run_id: old.run_id, summary: old.summary }]);
  assert.deepEqual((await service.read(next.work_id)).handoff?.find(fact => fact.kind === "approval"), preview.facts[at]);
  assert.deepEqual(await start([]), next);
  assert.equal(f.requests.length, 1, "a rejection must not wake the old model or start the new one");
  assert.equal(f.calls.length, 0);
  await service.send({ work_id: next.work_id, text: "Continue", request_id: "review-after" }, caller);
  const fresh = await pending(next.work_id);
  assert.ok(JSON.stringify(f.requests[1]).includes(old.summary));
  assert.notEqual(fresh.review_id, old.review_id);
  assert.equal(f.calls.length, 0);
  await service.outcomes.decide(next.work_id, { review_id: fresh.review_id, version: fresh.version, decision: "approve" });
  await until(async () => (await service.read(next.work_id)).work.state === "completed", "approved change");
  assert.equal(f.calls.length, 1);
  assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
});

test("handoff declines the step a work asks about without starting it, and the new conversation asks too", { timeout: 30_000 }, async t => {
  const seen: any[] = [];
  const report = (node: string, state: string) => () => { const said = JSON.stringify(seen.at(-1)); return reply({ name: "board-report", input: { board: said.match(/Conversation board: ([\w-]+)/u)![1]!,
    version: Number([...said.matchAll(/at version (\d+)/gu)].at(-1)?.[1] ?? 0), node, state, note: "Checked." } }); };
  const { service, project, completed, adapter } = await assistantJourney(t, [() => reply(),
    () => reply({ name: "board-plan", input: { nodes: [{ id: "guide", title: "Replace the guide" }, { id: "print", title: "Print the signs" }] } }), report("guide", "running"), report("guide", "succeeded"), report("print", "running")], seen);
  const caller = { project_ref: project }, id = (await service.send({ text: "Check Saturday", request_id: "held-before" }, caller)).work.work_id;
  await completed(id);
  await service.dispatcher.setAskEachStep(id, true);
  await service.send({ work_id: id, text: "Prepare the signs", request_id: "held-steps" }, caller);
  const [held] = await until(async () => { const { reviews } = await service.read(id); return reviews.length ? reviews : undefined; }, "the question before the next step");
  assert.equal(held!.kind, "step-continuation");
  const preview = await service.handoff.preview(id, project.project_id);
  assert.equal(preview.busy, false);
  const { work_id } = await service.handoff.start(id, project.project_id, { revision: preview.revision, omit: [] },
    { beforeEffect() {}, assertCurrent() {} });
  const next = await service.read(work_id), source = await service.read(id);
  assert.equal(next.ask_each_step, true);
  assert.equal(source.withdrawn_reviews?.[0]?.review_id, held!.review_id);
  assert.deepEqual(next.handoff?.filter(f => f.kind === "approval" || f.kind === "todo"), [{ kind: "approval", text: "Print the signs" }, { kind: "todo", text: "Print the signs" }]);
  const { tasks } = await adapter.conversationBoard!.read({ session_id: source.work.session_id!, runtime_id: "prologue" });
  assert.notEqual(tasks.find(task => task.title === "Print the signs")?.attempt?.run_id, held!.run_id, "the step never started");
  assert.equal(seen.length, 5, "the refusal wakes no model");
});

test("a handoff carries the unfinished steps the AI or the person wrote at any depth, and none that is finished, the Host's or someone else's to do", () => {
  const step = (title: string, more: Partial<AgentBoardTask> = {}): AgentBoardTask => ({ id: title, generation: 1, title, title_from: "ai", state: "queued", ...more });
  const self = { kind: "session", relation: "self", session_id: "s1" } as const;
  assert.deepEqual(openSteps([
    step("Programme", { state: "running", holder: self }), step("Book the hall", { parent: "Programme", state: "done" }), step("Send invitations", { parent: "Programme" }),
    step("Print maps", { state: "failed", holder: self }), step("Skipped", { state: "skipped" }), step("This round", { title_from: "host" }), step("Tell the neighbours", { title_from: "person", holder: self }),
    step("Sign the lease", { state: "waiting", holder: { kind: "person", actor_id: "web-user" } }),
    step("Compare quotes", { state: "running", holder: { kind: "session", relation: "subtask", session_id: "s2", subagent_id: "a", title: "Quotes" } }),
  ]), ["Programme", "Send invitations", "Print maps", "Tell the neighbours"]);
});

test("the assistant keeps its steps on the conversation's board: it plans them, reports them, and a handoff carries only those still open", { timeout: 30_000 }, async t => {
  const seen: any[] = [];
  const told = () => String(seen.at(-1).messages.at(-1).content[0]?.content);
  const board = () => JSON.stringify(seen.at(-1)).match(/Conversation board: ([\w-]+)/u)![1]!;
  const report = (node: string, state: string) => () => reply({ name: "board-report", input: { board: board(), version: Number(told().match(/at version (\d+)/u)?.[1] ?? 0), node, state, note: "Checked." } });
  const read = () => reply({ name: "board-read", input: { board: board() } });
  const answers: string[] = [], then = (next: () => Response) => () => { answers.push(told()); return next(); };
  const { service, project, completed, adapter } = await assistantJourney(t, [
    () => reply({ name: "ask-user", input: { why: "Which entrance?" } }),
    () => reply({ name: "board-plan", input: { nodes: [{ id: "guide", title: "Replace the guide" }, { id: "english", title: "Check English", dependsOn: ["guide"] }, { id: "print", title: "Print the signs" }] } }),
    // It then only says it is done, with two steps open: after three such replies that change nothing the round stops.
    report("guide", "running"), report("guide", "succeeded"), report("print", "running"), ...Array.from({ length: 4 }, () => () => reply()),
    // The work's own step stays the round's: another is not taken up, it is not reported finished, and steps are not nested out of reach.
    () => reply({ name: "board-open", input: { node: "english" } }), then(read), then(report("work", "succeeded")), then(read), then(report("work", "running")),
    then(() => reply({ name: "board-plan", input: { nodes: [{ id: "deep", title: "Too deep", parent: "english" }] } })), then(read), then(() => reply()),
  ], seen);
  const caller = { project_ref: project };
  const sent = await service.send({ text: "Prepare the programme", request_id: "gate-before" }, caller);
  const id = sent.work.work_id;
  const ask = await until(async () => (await service.read(id)).rounds[0]?.awaiting_input[0], "entrance question");
  await service.outcomes.answer(id, { run_id: sent.run_id!, pending_id: ask.pending_id, pending_revision: ask.pending_revision, text: "East gate" }, caller);
  await until(async () => (await service.read(id)).work.state === "failed", "the round stopped with steps open");
  const tasks = async () => (await adapter.conversationBoard!.read({ session_id: (await service.read(id)).work.session_id!, runtime_id: "prologue" })).tasks.map(task => [task.title, task.state, task.title_from]);
  assert.deepEqual(await tasks(), [["Replace the guide", "done", "ai"], ["Check English", "queued", "ai"], ["Print the signs", "held", "ai"]], "a step left running is held once nobody is doing it");
  await service.send({ work_id: id, text: "Go on", request_id: "gate-later" }, caller);
  await completed(id);
  assert.match(answers[0]!, /already hold this work's own step/u);
  for (const refused of [answers[2]!, answers[4]!]) assert.match(refused, /the person does not see reports on it/u, "neither its end nor its progress is written where nobody looks");
  assert.match(answers[5]!, /without a parent/u);
  assert.equal((await tasks()).length, 3, "nothing refused was written");
  const { facts } = await service.handoff.preview(id, project.project_id);
  assert.deepEqual(facts.filter(fact => fact.kind === "decision" || fact.kind === "todo"),
    [{ kind: "decision", text: "East gate" }, { kind: "todo", text: "Check English" }, { kind: "todo", text: "Print the signs" }]);
});

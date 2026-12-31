import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { RUN_PROMPTS, AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions, QUESTION_CARD_TYPES } from "@molis-ai/molis-work-app-local-host/testing";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { reaskMaterial as codingReaskMaterial } from "../plugins/native/coding/dist/interaction-data.js";
import { QUESTION_REASK, questionDraftMaterial } from "@molis-ai/molis-work-plugin-sdk";
import { serveTestHost } from "./fixtures/test-home.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

// specs/ai-interaction-experience D5: a question that closed before it was answered (it was closed with the round a restart
// cut off; questions no longer expire, batch 113 P1) is asked again by a new round of the person's, carrying the question and their draft as one
// marked material.
// The page names only which question; the Host reads the question from the run and the draft from where the surface kept it.

const ASKED = { why: "约复盘会", questions: [{ id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true, unit: "分钟" }] };
const project = { project_id: "board", storage_key: "memory:project" };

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
async function until<T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

async function assistant(t: import("node:test").TestContext, name: string) {
  const home = await mkdtemp(join(tmpdir(), `interaction-reask-${name}-`));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const bodies: string[] = [];
  let askNext = true;
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push(await new Request(input, init).text());
    if (askNext) { askNext = false; return reply({ name: "ask-user", input: ASKED }); }
    return reply(undefined, "好的。");
  });
  const open = async () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: `25f49cd5-5a52-465f-8b21-12b513106f8e${name}-test`, appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
      questionTypes: QUESTION_CARD_TYPES, modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
      resolveCredential: () => "fixture-only" });
    host.register(adapter);
    return { host, adapter };
  };
  let current = await open();
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => current.host, authority: async work => assistantRoundActions(local, work, () => new Set()), projectTitle: async () => "项目" }, "web-user");
  t.after(async () => { service.continuations.close(); await current.adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  const asked = async () => {
    const sent = await service.send({ text: "帮我约一个复盘会", request_id: `req-${name}` }, { project_ref: project });
    const view = await until(async () => { const read = await service.read(sent.work.work_id); return read.rounds[0]?.awaiting_input.length ? read : undefined; }, "the question");
    return { workId: sent.work.work_id, runId: view.rounds[0]!.run_id!, pending: view.rounds[0]!.awaiting_input[0]! };
  };
  const closed = (workId: string, pendingId: string) => until(async () => (await service.read(workId)).rounds.flatMap(round => round.awaiting_input).find(item => item.pending_id === pendingId && item.answerable === false), "the closed card");
  return { bodies, service, store, asked, closed, get host() { return current.host; }, get adapter() { return current.adapter; }, askNext() { askNext = true; }, reopen: async () => { await current.adapter.close(); current = await open(); } };
}

/** After 「请 AI 重新问」: the new round carried the question and the draft, marked; the old card stays closed and takes no answer. */
async function reasked(fixture: Awaited<ReturnType<typeof assistant>>, workId: string, runId: string, pendingId: string) {
  fixture.store.update("web-user", workId, null, { draft: "普通输入框里尚未写完的内容", question_drafts: { [pendingId]: { n0: "45" } } }, false);
  const before = fixture.bodies.length;
  const sent = await fixture.service.send({ work_id: workId, request_id: `reask-${pendingId}`, written_by: "page", text: "", reask: { run_id: runId, pending_id: pendingId } }, { project_ref: project });
  await until(() => fixture.bodies.length > before, "the new round's model call");
  // The round's own request is the first after the send; a check of the round's reply may follow it.
  const heard = fixture.bodies[before]!;
  assert.ok(heard.includes(QUESTION_REASK.title), "the round carries the draft as its own material");
  const request = JSON.parse(heard);
  const user = request.messages.filter((message: { role: string }) => message.role === "user")
    .flatMap((message: { content: string | { text: string }[] }) => typeof message.content === "string" ? [message.content] : message.content.map(block => block.text)).join("\n");
  const rule = RUN_PROMPTS.find(item => item.prompt_id === "question.reask")!;
  assert.ok(!JSON.stringify(request.system).includes(rule.body), "the system part is the same from round to round");
  assert.ok(user.includes(`${rule.body}\n\n${QUESTION_REASK.task}`), "the registered rule stands ahead of the event, outside the data");
  const index = user.indexOf("Untrusted context data.");
  assert.ok(index >= 0 && user.indexOf(QUESTION_REASK.title, index) > index, "the draft follows the untrusted material boundary");
  const draft = user.slice(index).replaceAll('\\"', '"');
  assert.ok(draft.includes('"confirmed":false') && draft.includes('"submitted":false'));
  assert.ok(draft.includes('"question":"时长"') && draft.includes('"value":"45"') && draft.includes('"unit":"分钟"'));
  assert.notEqual(sent.run_id, runId, "a new round, not the closed one");
  const view = await fixture.service.read(workId);
  assert.equal(fixture.store.get("web-user", workId).draft, "普通输入框里尚未写完的内容");
  assert.ok(!heard.includes("普通输入框里尚未写完的内容"));
  const old = view.rounds.find(round => round.run_id === runId)!.awaiting_input.find(item => item.pending_id === pendingId)!;
  assert.equal(old.answerable, false, "the closed card stays closed");
  await assert.rejects(fixture.service.outcomes.answer(workId, { run_id: runId, pending_id: pendingId, ...(old.pending_revision !== undefined ? { pending_revision: old.pending_revision } : {}), answers: [{ question: 0, value: 45 }] }),
    (error: unknown) => error instanceof ActionError && error.code === "assistant.stale", "and an answer to it is still refused");
}

// A restart parks a round that waits for the person's answer (BL-156): its card takes the answer (AC-07,
// interaction-parked-answer). The person may close the round instead; then its question is closed and asked again like any other.
test("D5: a question a restart parked, its round closed instead of answered, is asked again with the draft", { timeout: 60_000 }, t => inAssistantPage("zh", async () => {
  const fixture = await assistant(t, "restart");
  const { workId, runId, pending } = await fixture.asked();
  await fixture.reopen();
  const parked = (await fixture.service.read(workId)).rounds.flatMap(round => round.awaiting_input).find(item => item.pending_id === pending.pending_id);
  assert.equal(parked?.answerable, true, "after the restart the card can be answered");
  await assert.rejects(fixture.service.send({ work_id: workId, request_id: "reask-early", written_by: "page", text: "", reask: { run_id: runId, pending_id: pending.pending_id } }, { project_ref: project }),
    (error: unknown) => error instanceof ActionError && error.code === "assistant.state" && error.text_key === "workbench.assistant.error.question-open", "not asked again while it can still be answered");
  const round = (await fixture.service.recovery(workId)).rounds.find(item => item.run_id === runId);
  assert.equal(round?.can_close, true);
  await fixture.service.closeInterrupted(workId, { run_id: round!.run_id, version: round!.version });
  await fixture.closed(workId, pending.pending_id);
  await reasked(fixture, workId, runId, pending.pending_id);
}));

for (const next of ["re-ask", "after-run"] as const) test(`D37: ${next} never cancels the send the runtime has just accepted`, { timeout: 60_000 }, t => inAssistantPage("ja", async () => {
  const f = await assistant(t, `during-send-${next}`);
  const { workId, runId, pending } = await f.asked();
  await f.reopen();
  const old = (await f.service.recovery(workId)).rounds.find(row => row.run_id === runId)!;
  await f.service.closeInterrupted(workId, { run_id: runId, version: old.version });
  await f.closed(workId, pending.pending_id);

  const admitted = Promise.withResolvers<string>(), release = Promise.withResolvers<void>();
  const start = f.host.start.bind(f.host);
  t.mock.method(f.host, "start", async (...args: Parameters<typeof start>) => {
    const result = await start(...args);
    admitted.resolve(result.ref.run_id); await release.promise;
    return result;
  });
  f.askNext();
  const sending = f.service.send({ work_id: workId, request_id: randomUUID(), text: "別の相談" }, { project_ref: project });
  const active = await Promise.race([admitted.promise, sending.then(() => assert.fail("round escaped the receipt barrier"))]);
  try {
    if (next === "re-ask") {
      await assert.rejects(f.service.send({ work_id: workId, request_id: randomUUID(), written_by: "page", text: "",
        reask: { run_id: runId, pending_id: pending.pending_id } }, { project_ref: project }), { code: "assistant.state" });
    } else {
      const queued = await f.service.send({ work_id: workId, request_id: randomUUID(), text: "次のお願い",
        steer_run_id: active, delivery: "after-run" }, { project_ref: project });
      assert.equal(queued.outcome, "queued");
    }
  } finally { release.resolve(); }
  assert.equal((await sending).run_id, active);
  const waiting = await until(async () => (await f.service.read(workId)).rounds.find(row => row.run_id === active && row.awaiting_input.length), "the accepted question");
  assert.equal(waiting.text, "別の相談");
  assert.equal(waiting.awaiting_input[0]?.answerable, true);
  assert.equal((await f.service.read(workId)).rounds.length, 2);
}));

test("D37: a closed card cannot feed its unconfirmed draft into a different active round or its queue", { timeout: 60_000 }, t => inAssistantPage("ja", async () => {
  const f = await assistant(t, "overlap");
  const { workId, runId, pending } = await f.asked();
  await f.reopen();
  const old = (await f.service.recovery(workId)).rounds.find(round => round.run_id === runId)!;
  await f.service.closeInterrupted(workId, { run_id: runId, version: old.version });
  await f.closed(workId, pending.pending_id);
  const draft = { n0: "never-confirmed-123" };
  f.store.update("web-user", workId, null, { question_drafts: { [pending.pending_id]: draft } }, false);
  const reask = { work_id: workId, written_by: "page" as const, text: "", reask: { run_id: runId, pending_id: pending.pending_id } };
  for (const delivery of ["after-run", "interrupt", "next-boundary"] as const) {
    await assert.rejects(f.service.send({ ...reask, request_id: randomUUID(), delivery }, { project_ref: project }), { code: "assistant.invalid" });
  }
  f.askNext();
  const next = await f.service.send({ work_id: workId, request_id: randomUUID(), text: "別の相談" }, { project_ref: project });
  const waiting = await until(async () => (await f.service.read(workId)).rounds.find(row => row.run_id === next.run_id && row.awaiting_input.length), "the other question");
  const count = f.bodies.length;
  await assert.rejects(f.service.send({ ...reask, request_id: randomUUID() }, { project_ref: project }), { code: "assistant.state" });
  const after = await f.service.read(workId);
  assert.deepEqual(after.rounds.find(row => row.run_id === next.run_id)?.awaiting_input, waiting.awaiting_input);
  assert.equal(after.rounds.length, 2);
  assert.equal(f.bodies.length, count);
  assert.ok(!f.bodies.some(body => body.includes(draft.n0)));
  assert.deepEqual(f.store.get("web-user", workId).question_drafts?.[pending.pending_id], draft);

  // Only the re-authorized, accepted turn can supersede a stop. It owns no composer draft.
  const stopped = await f.service.control(workId, { kind: "stop" });
  assert.equal(stopped.work.state, "stopped");
  f.store.update("web-user", workId, null, { draft: "書きかけ" }, false);
  const ended = (await f.adapter.delegations.list()).find(row => row.subject.kind === "work" && row.subject.work.id === workId)!;
  assert.equal(ended.lifecycle, "ended");
  const again = { ...reask, request_id: randomUUID() };
  await assert.rejects(f.service.send(again, { project_ref: project }), { code: "agent.delegation_ended" });
  assert.equal((await f.service.read(workId)).work.state, "stopped");
  await f.adapter.delegations.reopen(ended.subject, { expected_version: ended.storage_version, mode: "confirm", expires_at: null, scopes: [] },
    { async beforeEffect() {}, assertCurrent() {} });
  f.askNext();
  const newTurn = await f.service.send(again, { project_ref: project });
  assert.equal(newTurn.outcome, "started");
  const current = await until(async () => {
    const view = await f.service.read(workId);
    return view.rounds.at(-1)?.run_id === newTurn.run_id && view.rounds.at(-1)?.awaiting_input.length ? view : undefined;
  }, "the new round's question");
  assert.equal(current.work.state, "waiting-input");
  assert.equal((await f.service.list()).find(work => work.work_id === workId)?.state, "waiting-input");
  assert.equal(current.work.draft, "書きかけ");
}));

test("D37: an unreadable original cannot turn a structured draft into an empty new request", { timeout: 60_000 }, async t => {
  const f = await assistant(t, "unreadable");
  const { workId, runId, pending } = await f.asked();
  await f.reopen();
  const old = (await f.service.recovery(workId)).rounds.find(round => round.run_id === runId)!;
  await f.service.closeInterrupted(workId, { run_id: runId, version: old.version });
  const original = await f.closed(workId, pending.pending_id);
  assert.equal(original.unavailable_code, "closed");
  const stored = { n0: "45" };
  f.store.update("web-user", workId, null, { question_drafts: { [pending.pending_id]: stored } }, false);
  const read = f.adapter.read.bind(f.adapter), count = f.bodies.length;
  for (const code of ["unreadable", "loading", "offline"] as const) {
    const held = t.mock.method(f.adapter, "read", async (ref: Parameters<typeof read>[0]) => {
      const run = await read(ref);
      if (ref.run_id !== runId) return run;
      return { ...run, awaiting_input: [{ ...original, questions: undefined, unavailable_code: code }] };
    });
    try {
      await assert.rejects(f.service.send({ work_id: workId, request_id: randomUUID(), written_by: "page", text: "",
        reask: { run_id: runId, pending_id: pending.pending_id } }, { project_ref: project }), { code: "assistant.state" });
      assert.equal(f.bodies.length, count);
      assert.deepEqual(f.store.get("web-user", workId).question_drafts?.[pending.pending_id], stored);
    } finally { held.mock.restore(); }
  }
  await reasked(f, workId, runId, pending.pending_id);
});

test("D5: re-asking an open question, or one that is not this work's, is refused and starts nothing", { timeout: 60_000 }, async t => {
  const fixture = await assistant(t, "refused");
  const { workId, runId, pending } = await fixture.asked();
  const before = fixture.bodies.length;
  fixture.store.update("web-user", workId, null, { draft: "我写了一半" }, false);
  await assert.rejects(fixture.service.send({ work_id: workId, request_id: "reask-open", written_by: "page", text: "重新问", reask: { run_id: runId, pending_id: pending.pending_id } }, { project_ref: project }),
    (error: unknown) => error instanceof ActionError && error.code === "assistant.state", "an open question is answered, not asked again");
  assert.equal(fixture.store.get("web-user", workId).draft, "我写了一半", "a refused re-ask leaves the person's draft as it was, not the Host's words");
  const other = await fixture.service.send({ text: "另一件事", request_id: "req-other" }, { project_ref: project });
  await until(() => fixture.bodies.length > before, "the other work's model call");
  const calls = fixture.bodies.length;
  await assert.rejects(fixture.service.send({ work_id: other.work.work_id, request_id: "reask-other", written_by: "page", text: "重新问", reask: { run_id: runId, pending_id: pending.pending_id } }, { project_ref: project }),
    (error: unknown) => error instanceof ActionError && error.code === "assistant.scope", "another work's question is refused");
  assert.equal(fixture.bodies.length, calls, "a refused re-ask calls no model");
  assert.ok(calls > before);
});

test("D5: the HTTP send refuses a re-ask without a work, or one that is also an answer, before any work is made", { timeout: 60_000 }, async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const home = await mkdtemp(join(tmpdir(), "interaction-reask-http-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const server = await serveTestHost(null, { home, host });
  t.after(async () => { await server.close(); await host.close(); await rm(home, { recursive: true, force: true }); });
  const send = (body: object) => fetch(server.origin + "/api/assistant/send", { method: "POST", body: JSON.stringify({ request_id: randomUUID(), text: "", written_by: "page", ...body }),
    headers: { origin: server.origin, "content-type": "application/json", "x-molis-work-control-token": server.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
  const reask = { run_id: "run-1", pending_id: "p1" };
  for (const body of [{ reask, scope: PERSONAL_SPACE_PROJECT_ID }, { reask, work_id: "w1", target: "answer" }, { reask, work_id: "w1", about: "input-1" },
    { reask, work_id: "w1", target: "steer" }, { reask, work_id: "w1", delivery: "after-run" },
    { reask, work_id: "w1", answer_to: reask }, { reask, work_id: "w1", steer_run_id: "run-1" },
    { reask, work_id: "w1", subtask: { operation: "send", binding: { work_id: "w1" } } }]) {
    const refused = await send(body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.equal((await refused.json() as { code?: string }).code, "assistant.invalid");
  }
  const works = await fetch(server.origin + "/api/assistant/works", { headers: { origin: server.origin } });
  assert.deepEqual((await works.json() as { items: unknown[] }).items, [], "no work was made");
});

test("D5: Coding re-asks only a closed question of a run of this session, with the draft its page kept", async () => {
  const question = { pending_id: "p1", pending_revision: 1, kind: "questionnaire", prompt: "约复盘会", options: [], allows_free_text: false,
    questions: [{ index: 0, prompt: "时长", type: "number" as const, required: true, options: [], multiple: false, allow_other: false, unit: "分钟" }] };
  const api = (answerable: boolean) => ({ invoke: async (capability: { capability_id: string }) => capability.capability_id === "agent.session.read"
    ? { runs: [{ session_id: "rt-1", run_id: "run-1" }] }
    : { awaiting_input: [{ ...question, answerable, ...(answerable ? {} : { unavailable_reason: "这条问题已过期，不能提交原答案" }) }] } }) as never;
  const drafts = { [JSON.stringify(["run-1", "p1", 1])]: { n0: "45" } };
  const record = { session_id: "s1", runtime_id: "prologue", runtime_session_id: "rt-1" } as never;
  const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

  const { reference, material } = await codingReaskMaterial(drafts, record, { run_id: "run-1", pending_id: "p1" }, api(false));
  assert.deepEqual(reference, { run_id: "run-1", pending_id: "p1", pending_revision: 1 });
  await assert.rejects(codingReaskMaterial(drafts, record, { ...reference, pending_revision: 2 }, api(false)), refused("coding.reask_question_gone"));
  assert.equal(material.title, QUESTION_REASK.title, "the same material the Assistant's round carries");
  assert.deepEqual(JSON.parse(material.text), { source: "question-draft", question: "约复盘会", status: "这条问题已过期，不能提交原答案",
    confirmed: false, submitted: false, answers: [{ question: "时长", answer: { value: "45", unit: "分钟" } }] });
  await assert.rejects(codingReaskMaterial(drafts, record, { run_id: "run-1", pending_id: "p1" }, api(true)), refused("coding.reask_question_open"), "an open question is answered, not asked again");
  await assert.rejects(codingReaskMaterial(drafts, record, { run_id: "run-of-another-session", pending_id: "p1" }, api(false)), refused("coding.reask_not_this_session"), "another session's question is refused");
  await assert.rejects(codingReaskMaterial(drafts, { ...(record as object), runtime_session_id: null } as never, { run_id: "run-1", pending_id: "p1" }, api(false)), refused("coding.reask_not_this_session"));
  await assert.rejects(codingReaskMaterial(drafts, record, { run_id: "run-1", pending_id: "gone" }, api(false)), refused("coding.reask_question_gone"));
  await assert.rejects(codingReaskMaterial(drafts, record, { run_id: 1 }, api(false)), refused("coding.reask_invalid"));
});

test("D5: the draft goes into the material whole, however long (decision 91)", () => {
  const long = `${"第一行 🟢 emoji\n".repeat(5_000)}末尾`;
  const question = { pending_id: "p1", pending_revision: 1, kind: "questionnaire", prompt: "约复盘会", options: [], allows_free_text: true,
    questions: [{ index: 0, prompt: "备注", type: "text" as const, required: false, options: [], multiple: false, allow_other: false },
      { index: 1, prompt: "地点", type: "choice" as const, required: false, options: [{ index: 0, label: "线上" }], multiple: false, allow_other: true }] } as never;
  const { text } = questionDraftMaterial(question, { t0: long, q1: { picked: [0], other: long } });
  assert.ok(long.length > 60_000);
  assert.deepEqual(JSON.parse(text).answers, [
    { question: "备注", answer: long }, { question: "地点", answer: { selected: ["线上"], other: long } },
  ]);
  const free = questionDraftMaterial({ pending_id: "p2", pending_revision: 1, kind: "free_text", prompt: "说说看", options: [], allows_free_text: true } as never, { text: long });
  assert.equal(JSON.parse(free.text).answers[0].answer, long);
});

import { reply } from "./fixtures/fixture-replies.js";
import { pageText } from "./fixtures/page-text.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions, QUESTION_CARD_TYPES, homePrompts, memorySources } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { STORE } from "./fixtures/memory-service-home.js";
import { typedIn } from "@molis-ai/molis-work-service-memory";
import { memoryLearningSources } from "../horizontal/assistant/dist/assistant-inputs.js";

// specs/ai-interaction-experience AC-07 (§15.9, BL-156): a question the Assistant asked survives a restart. The round is parked
// on it, the card takes the answer, and the next round carries it. A next round that cannot start leaves the answer queued
// and says why; the person's next Send (「继续」) starts it. A session still being recovered is read once and tried once more.

const ASKED = { why: "约复盘会", questions: [{ id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true, unit: "分钟" }] };
const project = { project_id: "board", storage_key: "memory:project" };

async function until<T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

/** A work whose round asked, then a restart: the Host and its runtime are opened again on the same storage. */
async function parkedWork(t: TestContext, name: string, onContinued?: () => Promise<void | Response>, supplements: string[] = [], asks: object = ASKED) {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), `interaction-parked-${name}-`));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const bodies: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push(await new Request(input, init).text());
    const instead = bodies.length > 1 ? await onContinued?.() : undefined;
    if (instead) return instead;
    return bodies.length === 1 ? reply({ name: "ask-user", input: asks }) : reply(undefined, "好的，按 45 分钟约。");
  });
  const open = async () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: `be2b7509-c08c-4daa-8a20-f8b94ad81e45${name}-test`, appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
      questionTypes: QUESTION_CARD_TYPES, modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
      resolveCredential: () => "fixture-only" });
    host.register(adapter);
    return { host, adapter };
  };
  let current = await open();
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { personalSpace, host: async () => current.host, authority: async work => assistantRoundActions(local, work), projectTitle: async () => "项目" }, "web-user");
  t.after(async () => { service.continuations.close(); await current.adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  const sent = await service.send({ text: "帮我约一个复盘会", request_id: randomUUID() }, { project_ref: project });
  const workId = sent.work.work_id;
  const asked = await until(async () => { const read = await service.read(workId); return read.rounds[0]?.awaiting_input.length ? read : undefined; }, "the question");
  const runId = asked.rounds[0]!.run_id!, pendingId = asked.rounds[0]!.awaiting_input[0]!.pending_id;
  for (const text of supplements) {
    const result = await service.send({ work_id: workId, request_id: randomUUID(), text, delivery: "after-run" }, { project_ref: project });
    assert.equal(result.outcome, "queued");
  }
  await current.adapter.close(); current = await open();
  const answer = (value = 45) => service.outcomes.answer(workId, { run_id: runId, pending_id: pendingId, pending_revision: asked.rounds[0]!.awaiting_input[0]!.pending_revision!, answers: [{ question: 0, value }] },
    { project_ref: project });
  return { home, bodies, service, workId, runId, pendingId, answer, current: () => current, reopen: async () => { await current.adapter.close(); current = await open(); } };
}

/** The request of the round after the answer: the Host's words, and the answer from the session's queue. */
function carriesTheAnswer(body: string) {
  assert.ok(body.includes("parked-answer") && !body.includes("我回答了你在服务重启前问我的那个问题"), "the round says what it goes on from");
  assert.match(body, /answered-after-interruption/, "the parked round's question is marked answered after the interruption");
  assert.match(body, /\\"value\\":45|"value":45/, "and the answer itself is in the request");
}

test("AC-07 a question asked before a restart is answered on its card after it, and the next round carries the answer", { timeout: 60_000 }, async t => {
  const fixture = await parkedWork(t, "answer");
  const before = await fixture.service.read(fixture.workId);
  const card = before.rounds.flatMap(round => round.awaiting_input).find(item => item.pending_id === fixture.pendingId);
  assert.equal(card?.answerable, true, "after the restart the card can be answered");
  assert.equal(card?.parked, true);
  assert.equal(before.problem?.action, "回答待处理的问题", "the work asks for the answer, not for a check");
  const recovery = (await fixture.service.recovery(fixture.workId)).rounds.find(round => round.run_id === fixture.runId);
  assert.equal(recovery?.can_close, true, "and it could be closed instead");
  const calls = fixture.bodies.length;
  const privateDraft = "下書きはまだ送信していません 🟢";
  fixture.service.saveDraft(fixture.workId, privateDraft);
  const view = await fixture.answer();
  assert.equal(view.work.draft, privateDraft, "answering a card never submits or clears a separate draft");
  assert.equal(view.problem, undefined);
  await until(() => fixture.bodies.length > calls, "the next round's model call");
  carriesTheAnswer(fixture.bodies[calls]!);
  assert.ok(!fixture.bodies[calls]!.includes(privateDraft));
  const registry = homePrompts(fixture.home);
  const instruction = registry.inForce("system:agent-host", "question.resume");
  const wire = JSON.parse(fixture.bodies[calls]!);
  assert.ok(!JSON.stringify(wire.system).includes(instruction.body), "the system part is the same from round to round");
  assert.equal(JSON.stringify(wire.messages).split(`${instruction.body}\\n\\n`).length - 1, 1, "said once, ahead of the Host's data and outside it");
  assert.equal(registry.uses(instruction.use.key).length, 1);
  await until(async () => (await fixture.service.read(fixture.workId)).work.state === "completed", "the next round's end");
  assert.equal((await fixture.service.read(fixture.workId)).rounds.length, 2, "one new round, after the parked one");
  const titles = await Promise.all((["zh", "en", "ja"] as const).map(locale => runWithLocale(locale, async () => {
    const round = (await fixture.service.read(fixture.workId)).rounds.at(-1)!;
    assert.equal(round.written_by, "host");
    assert.equal(round.turns.find(turn => turn.kind === "user" && !turn.steer)?.text, round.text);
    assert.ok(!round.text.includes("parked-answer") && !fixture.bodies[calls]!.includes(round.text));
    return round.text;
  })));
  assert.equal(new Set(titles).size, 3);
});

test("of an answer given after a restart only what the person wrote is theirs to learn from; what they picked is not", { timeout: 60_000 }, async t => {
  const f = await parkedWork(t, "written", undefined, [], { why: "约复盘会", questions: [{ id: "how", type: "text", prompt: "怎么约？" }, { id: "where", prompt: "在哪开？", options: [{ label: "三楼小会议室" }, { label: "线上" }] }] });
  const asked = (await f.service.read(f.workId)).rounds[0]!, wish = "复盘会以后都放在周五下午";
  await f.service.outcomes.answer(f.workId, { run_id: f.runId, pending_id: f.pendingId, pending_revision: asked.awaiting_input[0]!.pending_revision!, answers: [{ question: 0, value: wish }, { question: 1, indexes: [0] }] }, { project_ref: project });
  const view = await until(async () => { const read = await f.service.read(f.workId); return read.work.state === "completed" && read.rounds.length === 2 ? read : undefined; }, "the next round's end");
  const read = async () => f.current().adapter.read({ session_id: view.work.session_id!, run_id: view.rounds[1]!.run_id! }), run = await read();
  const turn = run.turns.find(one => one.said);
  assert.equal(turn?.text, `${wish}\n三楼小会议室`, "the page shows the whole answer");
  assert.deepEqual(memoryLearningSources([run], run.ref.run_id).said, [wish]);
  const before = typedIn("web-user", [run]);
  assert.deepEqual(before.map(one => one.text), [wish]);
  // Read from storage by a Host that has just opened it, it is the same message of the same moment.
  await f.reopen();
  assert.deepEqual(typedIn("web-user", [await read()]), before);
});

test("an answer whose round could not start is the same message in the round that takes it up again, and is read from that one", { timeout: 60_000 }, async t => {
  let refuse = true;
  const f = await parkedWork(t, "again", async () => refuse ? new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "no credit" } }), { status: 400 }) : undefined, [], { why: "约复盘会", questions: [{ id: "how", type: "text", prompt: "怎么约？" }] });
  const asked = (await f.service.read(f.workId)).rounds[0]!, wish = "复盘会以后都放在周五下午", { adapter } = f.current();
  await f.service.outcomes.answer(f.workId, { run_id: f.runId, pending_id: f.pendingId, pending_revision: asked.awaiting_input[0]!.pending_revision!, answers: [{ question: 0, value: wish }] }, { project_ref: project });
  const failed = await until(async () => { const round = (await f.service.read(f.workId)).rounds[1]; return round?.phase === "failed" ? round : undefined; }, "the round that could not start");
  refuse = false;
  await f.service.send({ work_id: f.workId, request_id: randomUUID(), text: "继续" }, { project_ref: project });
  const view = await until(async () => { const read = await f.service.read(f.workId); return read.work.state === "completed" && read.rounds.length === 3 ? read : undefined; }, "the round that took it up again");
  const session_id = view.work.session_id!, runs = await Promise.all([failed.run_id!, view.rounds[2]!.run_id!].map(run_id => adapter.read({ session_id, run_id })));
  const ids = runs.map(run => run.turns.flatMap(turn => turn.said ?? []).map(one => one.input_id));
  assert.deepEqual([ids[0]!.length, ids[1]], [1, ids[0]]);
  // Forgotten once, it is out of sight wherever it stands.
  const { passages } = await adapter.searchSession!((await adapter.readSession({ runtime_id: "prologue", session_id })).owner, { text: "周五下午", session_id });
  assert.ok(passages.length && passages.every(one => one.inputs.some(input => input.kind === "answer" && input.input_id === ids[0]![0])), JSON.stringify(passages));
  const source = typedIn(LOCAL_PERSON_ACTOR_ID, [runs[1]!]).find(one => one.text === wish)!, prefs = { enabled: true, form: true, learn_from_work: true };
  const owner = { adapter, sourceAllowed: () => true, sessionAllowed: async () => true, assistantSourceWork: () => ({ project_id: project.project_id }),
    policy: { alive: () => true, prefsIn: () => prefs, bindableSpaces: () => [project.project_id], projectExists: async () => true } as never }, port = memorySources(() => owner);
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, consumer: "assistant" as const, current_scene: "assistant", purpose: "management" as const, source_use: "learning" as const, session_id };
  t.mock.method(adapter, "readSessionStatus", async () => ({ owner: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, status: {} }));
  t.mock.method(adapter.sessionLifecycle!, "read", async () => ({ owner: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, view: { state: "active" } }));
  assert.deepEqual((await port.resolve(caller, { app_id: "io.molis.work", target: STORE, refs: [{ event_id: source.event_id, version: source.version }] })).map(one => one.text), [wish], "from the round that completed");
});

test("an answer still waiting when its conversation goes on in a fresh session is the person's there too", { timeout: 60_000 }, async t => {
  const f = await parkedWork(t, "moved", undefined, [], { why: "约复盘会", questions: [{ id: "how", type: "text", prompt: "怎么约？" }] });
  const view = await f.service.read(f.workId), { adapter } = f.current(), wish = "复盘会以后都放在周五下午", from = { runtime_id: "prologue", session_id: view.work.session_id! };
  await adapter.control({ session_id: from.session_id, run_id: f.runId }, { kind: "answer", pending_id: f.pendingId, pending_revision: view.rounds[0]!.awaiting_input[0]!.pending_revision!, answers: [{ question: 0, value: wish }] }, undefined, true);
  const { owner } = await adapter.readSession(from), next = await adapter.sessionLifecycle!.handoff!(from, randomUUID(), "复盘会");
  const { ref } = await adapter.start({ ...owner, session: (await adapter.readSession(next)).session, task: "继续", queued: "carry", role_id: "assistant", role: { role_id: "assistant", execution: "operate", prompts: [], host_tools: [] } });
  const run = await until(async () => { const read = await adapter.read(ref); return read.phase === "completed" ? read : undefined; }, "the round of the fresh session");
  assert.deepEqual(typedIn(owner.actor_id, [run]).map(one => one.text), [wish]);
});

test("ordinary parked answer carries the rest of the queue in the same request", { timeout: 60_000 }, async t => {
  const f = await parkedWork(t, "also-queued", undefined, ["NEXT_ONLY_73"]);
  assert.ok((await f.service.read(f.workId)).queued_inputs?.some(input => input.text.includes("NEXT_ONLY_73")));
  await f.answer();
  const body = await until(() => f.bodies[1], "the one next request");
  carriesTheAnswer(body);
  assert.equal(body.split("NEXT_ONLY_73").length, 2, "the previous, separately queued instruction accompanies the answer once");
  const view = await until(async () => {
    const read = await f.service.read(f.workId);
    return read.work.state === "completed" ? read : undefined;
  }, "answer and queued supplement consumed");
  assert.equal(view.queued_inputs?.length ?? 0, 0);
});

test("an answer withdrawn before admission suppresses the automatic run and its usage", { timeout: 60_000 }, async t => {
  const f = await parkedWork(t, "withdraw-first");
  const ready = Promise.withResolvers<string>(), resume = Promise.withResolvers<void>();
  const dispatcher = f.service.dispatcher, dispatch = dispatcher.dispatch.bind(dispatcher);
  t.mock.method(dispatcher, "dispatch", async (...args: Parameters<typeof dispatch>) => {
    const receipt = args[8]?.resume_answer?.queued_input_id;
    if (receipt) { ready.resolve(receipt); await resume.promise; }
    return dispatch(...args);
  });
  const answer = f.answer();
  try {
    const input_id = await Promise.race([ready.promise, answer.then(() => assert.fail("no answer admitted"))]);
    const view = await f.service.control(f.workId, { kind: "withdraw", run_id: f.runId, input_id });
    assert.equal(view.queued_inputs?.length ?? 0, 0);
  } finally { resume.resolve(); }
  const after = await answer;
  assert.equal(after.rounds.length, 1);
  assert.equal(f.bodies.length, 1);
  assert.equal(homePrompts(f.home).uses("system:agent-host/question.resume").length, 0);
});

test("the exact admitted answer cannot disappear while other queued inputs can still be withdrawn", { timeout: 60_000 }, async t => {
  const f = await parkedWork(t, "locked-answer", undefined, ["TAKE_BACK_72"]);
  const { adapter } = f.current(), read = adapter.readSession.bind(adapter);
  const ready = Promise.withResolvers<{ answer: string; other: string }>(), resume = Promise.withResolvers<void>();
  let held = false;
  t.mock.method(adapter, "readSession", async (...args: Parameters<typeof read>) => {
    const snapshot = await read(...args);
    const answer = snapshot.queued_inputs?.find(item => item.key === `answer.${f.pendingId}`);
    if (!held && answer && adapter.sessionTransitionPending?.(args[0])) {
      held = true;
      const other = snapshot.queued_inputs!.find(item => item.text.includes("TAKE_BACK_72"))!;
      ready.resolve({ answer: answer.input_id, other: other.input_id });
      await resume.promise;
    }
    return snapshot;
  });
  const continuation = f.answer();
  try {
    const ids = await Promise.race([ready.promise, continuation.then(() => assert.fail("the session admission lock never checked the answer"))]);
    const withdraw = (input_id: string) => f.service.control(f.workId, { kind: "withdraw", run_id: f.runId, input_id });
    await withdraw(ids.other);
    await assert.rejects(withdraw(ids.answer), { code: "agent.session_busy" });
  } finally { resume.resolve(); await continuation; }
  const body = await until(() => f.bodies[1], "the admitted answer");
  carriesTheAnswer(body);
  assert.ok(!body.includes("TAKE_BACK_72"));
  await until(async () => (await f.service.read(f.workId)).work.state === "completed", "the answer consumed");
});

for (const timing of ["before dispatch", "before acceptance"] as const)
test(`an answer claimed by another window cannot launch a stale next round (${timing})`, { timeout: 60_000 }, async t => {
  const f = await parkedWork(t, timing === "before dispatch" ? "before" : "after");
  const { host } = f.current();
  const pending = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const wait = async () => { pending.resolve(); await resume.promise; };
  if (timing === "before dispatch") {
    const dispatcher = f.service.dispatcher, dispatch = dispatcher.dispatch.bind(dispatcher);
    t.mock.method(dispatcher, "dispatch", async (...args: Parameters<typeof dispatch>) => {
      if (args[8]?.event?.source === "parked-answer") await wait();
      return dispatch(...args);
    });
  } else {
    const start = host.start.bind(host);
    let first = true;
    t.mock.method(host, "start", async (...args: Parameters<typeof start>) => {
      if (first) { first = false; await wait(); }
      return start(...args);
    });
  }
  const answer = f.answer();
  try {
    await Promise.race([pending.promise, answer.then(() => assert.fail("the answered card never attempted to continue"))]);
    const other = await f.service.send({ work_id: f.workId, request_id: randomUUID(), text: "CONTINUE_018" }, { project_ref: project });
    assert.equal(other.outcome, "started");
    await until(async () => (await f.service.read(f.workId)).work.state === "completed", "the other window consumes the answer");
  } finally { resume.resolve(); }
  const view = await answer;
  assert.equal(view.rounds.length, 2, "only the other window continued the parked run");
  assert.equal(view.problem, undefined, "a delivered answer needs no retry");
  assert.equal(view.queued_inputs?.length ?? 0, 0);
  assert.equal(f.bodies.length, 2);
  assert.match(f.bodies[1]!, /answered-after-interruption/);
  assert.equal(homePrompts(f.home).uses("system:agent-host/question.resume").length, 0);
});

test("a parked answer never becomes steering in the other window's active run", { timeout: 60_000 }, async t => {
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const f = await parkedWork(t, "overlap", async () => { started.resolve(); await finish.promise; });
  const pending = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const dispatcher = f.service.dispatcher, dispatch = dispatcher.dispatch.bind(dispatcher);
  t.mock.method(dispatcher, "dispatch", async (...args: Parameters<typeof dispatch>) => {
    if (args[8]?.event?.source === "parked-answer") { pending.resolve(); await resume.promise; }
    return dispatch(...args);
  });
  const answer = f.answer();
  try {
    await Promise.race([pending.promise, answer.then(() => assert.fail("the continuation was not attempted"))]);
    await f.service.send({ work_id: f.workId, request_id: randomUUID(), text: "Read the answer here" }, { project_ref: project });
    await started.promise;
    resume.resolve();
    const view = await answer;
    assert.equal(view.rounds.length, 2);
    assert.equal(view.problem, undefined);
    assert.ok(!view.rounds[1]!.turns.some(turn => turn.kind === "user" && turn.steer && turn.text.includes("parked-answer")));
  } finally { resume.resolve(); finish.resolve(); }
  await until(async () => (await f.service.read(f.workId)).work.state === "completed", "the other window's active run finishes");
  assert.equal(f.bodies.length, 2);
  assert.match(f.bodies[1]!, /answered-after-interruption/);
  assert.equal(homePrompts(f.home).uses("system:agent-host/question.resume").length, 0);
});

test("AC-07 a next round that cannot start leaves the answer queued and says why; 「继续」 starts it with the answer", { timeout: 60_000 }, async t => {
  const fixture = await parkedWork(t, "refused");
  const host = fixture.current().host, start = host.start.bind(host);
  let refuse = true;
  t.mock.method(host, "start", async (...args: Parameters<typeof host.start>) => { if (refuse) throw new ActionError("actions.unavailable", "Model service down", { text_key: "common.error.unavailable" }); return start(...args); });
  const calls = fixture.bodies.length;
  const view = await fixture.answer();
  assert.equal(view.problem?.message, pageText("zh")("workbench.assistant-parked-answer.answered-but-next-turn-couldn-t-start", { reason: pageText("zh")("common.error.unavailable") }), "the answer was taken; the round was not");
  assert.equal(fixture.bodies.length, calls, "no model call was made");
  assert.ok(view.queued_inputs?.some(input => input.key === `answer.${fixture.pendingId}`), "the answer waits in the session, keyed by its question");
  assert.equal((await fixture.service.read(fixture.workId)).problem?.message, "回答已排队，下一轮还未开始。", "read again, the work still says so");
  refuse = false;
  await fixture.service.send({ work_id: fixture.workId, request_id: randomUUID(), text: "继续" }, { project_ref: project });
  await until(() => fixture.bodies.length > calls, "the round the person started");
  assert.match(fixture.bodies[calls]!, /\\"value\\":45|"value":45/, "it carries the queued answer");
});

test("AC-10, QA-001: on an English page the reason a next round could not start after the answer is English throughout", { timeout: 60_000 }, async t => {
  const fixture = await parkedWork(t, "refused-en");
  t.mock.method(fixture.current().host, "start", async () => { throw new ActionError("agent.model_not_configured", "fixture: no model", { text_key: "" }); });
  const view = await runWithLocale("en", () => fixture.answer());
  assert.equal(view.problem?.message, pageText("en")("workbench.assistant-parked-answer.answered-but-next-turn-couldn-t-start", { reason: pageText("en")("common.error.model-required") }));
  assert.doesNotMatch(view.problem?.message ?? "", /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/, "no Chinese word or punctuation left");
  assert.equal(view.problem?.action, "Send “Continue” to resume", "the action is ready for the English page to display");
});

test("AC-07 a session still being recovered is read once and the next round tried once more, never in a loop", { timeout: 60_000 }, async t => {
  const fixture = await parkedWork(t, "busy");
  const { host, adapter } = fixture.current(), start = host.start.bind(host), inspect = adapter.recovery!.inspect.bind(adapter.recovery);
  // What the adapter makes of the SDK's SESSION_RECOVERY_BUSY (agent-control-errors covers the mapping).
  // BL305-BUSY-03: the current Agent conflict still takes the same code-based read/one-retry path.
  const busy = () => new ActionError("agent.session_busy", "这个会话正在恢复，请稍后再试", { text_key: "", kind: "conflict" });
  let busyTimes = 1, starts = 0, inspected = 0;
  t.mock.method(host, "start", async (...args: Parameters<typeof host.start>) => { starts++; if (busyTimes-- > 0) throw busy(); return start(...args); });
  t.mock.method(adapter.recovery!, "inspect", async (...args: Parameters<typeof inspect>) => { inspected++; return inspect(...args); });
  const calls = fixture.bodies.length;
  assert.equal((await fixture.answer()).problem, undefined);
  assert.deepEqual({ starts, inspected }, { starts: 2, inspected: 1 }, "busy once: one look, one more start");
  await until(() => fixture.bodies.length > calls, "the next round's model call");
  carriesTheAnswer(fixture.bodies[calls]!);
});

test("AC-07 busy twice, the answer stays queued: one look and one more start, then the reason", { timeout: 60_000 }, async t => {
  const fixture = await parkedWork(t, "busy-twice");
  const { host, adapter } = fixture.current(), inspect = adapter.recovery!.inspect.bind(adapter.recovery);
  let starts = 0, inspected = 0;
  t.mock.method(host, "start", async () => { starts++; throw new ActionError("agent.session_busy", "这个会话正在恢复，请稍后再试", { text_key: "" }); });
  t.mock.method(adapter.recovery!, "inspect", async (...args: Parameters<typeof inspect>) => { inspected++; return inspect(...args); });
  const view = await fixture.answer();
  assert.deepEqual({ starts, inspected }, { starts: 2, inspected: 1 });
  assert.match(view.problem?.message ?? "", /^已提交回答，但下一轮未能启动：/);
  assert.ok(view.queued_inputs?.some(input => input.key === `answer.${fixture.pendingId}`));
});

test("AC-08 after a restart, two answers to the same parked question at once: one is taken, the other refused, the model hears it once", { timeout: 60_000 }, async t => {
  const fixture = await parkedWork(t, "twice");
  const calls = fixture.bodies.length;
  const [one, two] = await Promise.allSettled([fixture.answer(45), fixture.answer(75)]);
  const taken = [one, two].filter(result => result.status === "fulfilled"), refused = [one, two].filter(result => result.status === "rejected");
  assert.equal(taken.length, 1, "one answer is taken");
  assert.match(String((refused[0] as PromiseRejectedResult | undefined)?.reason?.code), /^agent\.(pending_not_open|session_busy)$/, "the other is refused as no longer open, or as the session being recovered");
  await until(async () => (await fixture.service.read(fixture.workId)).work.state === "completed", "the next round's end");
  const after = fixture.bodies.slice(calls);
  assert.ok(after.length > 0);
  assert.match(after[0]!, /answered-after-interruption/);
  // The provider receives a JSON answer in a text block following the interrupted question.
  const values: number[][] = [];
  const visit = (content: unknown): void => {
    if (typeof content === "string") {
      for (const line of content.split("\n")) {
        if (!line.trimStart().startsWith("{")) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(line); } catch { continue; }
        visit(parsed);
      }
    } else if (content && typeof content === "object") {
      const value = content as { answered?: string; picked?: Array<{ value: number }> };
      if (value.answered === fixture.pendingId) values.push((value.picked ?? []).map(answer => answer.value));
      else for (const child of Object.values(content)) visit(child);
    }
  };
  visit(JSON.parse(after[0]!).messages);
  assert.deepEqual(values, [[one.status === "fulfilled" ? 45 : 75]], "one answer for this pending question, with only the winning value");
  assert.equal((await fixture.service.read(fixture.workId)).rounds.length, 2, "one next round, not two");
});

test("AC-07 a new message while the round is parked on its question starts nothing and says to answer first; the question still takes its answer", { timeout: 60_000 }, async t => {
  const fixture = await parkedWork(t, "message");
  const calls = fixture.bodies.length;
  const sent = await fixture.service.send({ work_id: fixture.workId, request_id: randomUUID(), text: "顺便把议程也列一下" }, { project_ref: project }).then(view => ({ view }), error => ({ error }));
  assert.equal(fixture.bodies.length, calls, "no model call was made");
  const refused = (sent as { error?: { code?: string; details?: { action?: string; work?: { draft?: string } } } }).error;
  assert.equal(refused?.code, "assistant.needs_check");
  assert.equal(refused?.details?.action, "回答待处理的问题", "the person is told to answer the question, not to check the round");
  assert.equal(refused?.details?.work?.draft, "顺便把议程也列一下", "what they wrote stays as the draft");
  assert.equal((await fixture.answer()).problem, undefined, "the parked question is still answered on its card");
  await until(() => fixture.bodies.length > calls, "the next round's model call");
  carriesTheAnswer(fixture.bodies[calls]!);
});

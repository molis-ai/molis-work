import { allowedEditor } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { toolField, untilSetup } from "./fixtures/connector-assistant-model.js";
import { assistantServiceFor, ensureSystemAgentService, homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { testProjectReference } from "./fixtures/test-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { ASSISTANT_PLUGIN_ID, type AssistantExecutorOffer, type AssistantSendResult, type AssistantWork, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { toldOnce } from "@molis-ai/molis-work-contracts/services/work-line";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { roundPointers } from "./fixtures/round-parts.js";
import { untilPasses } from "./fixtures/until-passes.js";
import { hostBackgroundTasks } from "../apps/local-host/dist/home-overview.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// specs/archive/repository-anti-corruption PG-036 (C8-3), on a real Home: the Assistant finds Coding as an executor by the work-executor
// protocol Coding publishes (C8-2), offers it with the ways its own `state` gives, and carries a work in a Coding session that
// Coding's page shows. Nothing in the Assistant names Coding.

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";

test("RAC-445 RAC-446 on a real Home the Assistant offers Coding by its protocol roles and carries a work in a session Coding's page shows", { timeout: 150_000 }, async t => {
  const f = await codingProductHost(t, async () => cogniaModelResponse("好的。"));
  const project = f.project.project_id;

  // RAC-445: the project's executors are the plugins that publish the whole protocol; Coding's ways are its own.
  const offers = await f.call<{ executors: AssistantExecutorOffer[] }>(project, "/api/assistant/executors");
  assert.equal(offers.status, 200, JSON.stringify(offers.body));
  const coding = offers.body.executors.find(offer => offer.plugin_id === CODING);
  assert.ok(coding, JSON.stringify(offers.body));
  assert.equal(coding.problem, undefined);
  assert.deepEqual(coding.modes.map(mode => mode.id), ["execute", "discuss", "plan", "review"]);
  assert.equal(coding.default_mode, "execute");
  assert.deepEqual(coding.modes.map(mode => mode.title), ["直接改", "只看不改", "规划", "评审"]);
  const english = await f.call<{ executors: AssistantExecutorOffer[] }>(project, "/api/assistant/executors", undefined, "en");
  assert.equal(english.status, 200, JSON.stringify(english.body));
  assert.deepEqual(english.body.executors.find(offer => offer.plugin_id === CODING)?.modes.map(mode => mode.title),
    ["Make changes", "Only look", "Plan", "Review"]);
  assert.deepEqual(Object.keys(coding.capability_ids).sort(), ["run.start", "session.update"]);

  // RAC-446: a new work naming Coding by its plugin id opens a Coding session in the chosen way; Coding's page reads the same session and round.
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { text: "把登录改到新接口", request_id: randomUUID(),
    scope: project, executor: { kind: "plugin", plugin_id: CODING }, mode: "plan" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.work.executor.kind, "plugin");
  const sessionId = (sent.body.work.executor as { session_id: string }).session_id;
  assert.ok(sessionId);
  let view: AssistantWorkView | undefined;
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    view = (await f.call<AssistantWorkView>(project, `/api/assistant/works/${sent.body.work.work_id}`)).body;
    if (view.work.state === "completed") break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(view?.work.state, "completed", "the Coding round ended");
  assert.deepEqual(view!.rounds.map(round => round.executor), ["plugin"]);
  assert.deepEqual(view!.objects.map(object => [object.relation, object.subject.kind, object.subject.id]), [["session", "coding_session", sessionId]]);
  assert.equal((view!.work.executor as { mode?: string }).mode, "plan");
  const page = await f.call<{ configuration: { intent: string }; runs: Array<{ ref: { run_id: string } }> }>(project, `/api/plugins/${CODING}/sessions/${sessionId}`);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.equal(page.body.configuration.intent, "plan", "the way the Assistant opened it with is the page's setting");
  assert.deepEqual(page.body.runs.map(run => run.ref.run_id), [view!.rounds[0]!.run_id], "the page shows the round the Assistant started");
});

test("125-3a a round of a work Coding carries is told once: by the Assistant what it handed over, by Coding what the person starts there", { timeout: 150_000 }, async t => {
  let asked = false;
  const f = await codingProductHost(t, async request => !asked && JSON.stringify(request).includes("再改一处") && (asked = true)
    ? cogniaScriptedResponse({ name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: "哪一处？" }] } }) : cogniaModelResponse("好的。"), { memoryExtractAside: true }), project = f.project.project_id;
  const told = () => (withPersonNotices(f.home, false, ({ all }) => [...all.current(), ...all.earlier(null, 20).items]) ?? []).map(row => row.channel_id).filter(kind => ["confirm", "stuck", "done"].includes(kind)).sort();
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { text: "把登录改到新接口", request_id: randomUUID(), scope: project, executor: { kind: "plugin", plugin_id: CODING }, mode: "execute" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const { work_id, executor } = sent.body.work, page = `/api/plugins/${CODING}/sessions/${(executor as { session_id: string }).session_id}`;
  // The Assistant looks as its own list does whenever it is read.
  const reaches = async (state: string, kinds: readonly string[]) => {
    let now: unknown;
    for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) {
      now = [(await f.call<{ items: AssistantWork[] }>(project, "/api/assistant/works")).body.items.find(work => work.work_id === work_id)?.state, told()];
      if (JSON.stringify(now) === JSON.stringify([state, kinds])) return;
    }
    assert.deepEqual(now, [state, kinds]);
  };
  await reaches("completed", ["done"]);

  const begun = await f.call<{ run: { ref: { session_id: string; run_id: string } } }>(project, page + "/runs", { task: "再改一处", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(begun.status, 200, JSON.stringify(begun.body));
  await reaches("waiting-input", ["confirm"]);
  // Looked at again, the Assistant still says nothing of a question that is the platform's to tell in Coding's name.
  await reaches("waiting-input", ["confirm"]);
  const { ref } = begun.body.run, [pending] = (await f.call<{ runs: AgentRunView[] }>(project, page)).body.runs.at(-1)!.awaiting_input;
  assert.equal((await f.call(project, page + "/control", { run_id: ref.run_id, kind: "answer", pending_id: pending!.pending_id, pending_revision: pending!.pending_revision, answers: [{ question: 0, value: "标题" }] })).status, 200);
  await reaches("completed", ["done"]);
});

test("125-3a a question of work Coding was handed still stands on the page after a restart, and its end is told once it is answered", { timeout: 150_000 }, async t => {
  const f = await codingProductHost(t, async (_request, turn) => turn === 1 ? cogniaScriptedResponse({ name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: "哪一处？" }] } }) : cogniaModelResponse("改好了。"), { memoryExtractAside: true }), project = f.project.project_id;
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { text: "把登录改到新接口", request_id: randomUUID(), scope: project, executor: { kind: "plugin", plugin_id: CODING }, mode: "execute" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const page = `/api/plugins/${CODING}/sessions/${(sent.body.work.executor as { session_id: string }).session_id}`;
  const shown = async () => (await f.call<{ notifications: PersonNotifications }>(project, "/api/attention")).body.notifications.items.map(({ notification_id, text }) => [notification_id, "key" in text ? text.key : text.literal]);
  const reaches = async (words: string) => {
    let now: unknown;
    for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) { const items = await shown(); now = items; if (items.length === 1 && items[0]![1] === words) return items; }
    assert.fail(`not shown: ${words} ${JSON.stringify(now)}`);
  };
  const asked = await reaches("workbench.assistant-notice.waiting-input");
  await f.restart();
  assert.deepEqual(await reaches("workbench.assistant-notice.waiting-input"), asked);
  const { ref, awaiting_input: [pending] } = (await f.call<{ runs: AgentRunView[] }>(project, page)).body.runs.at(-1)!;
  assert.equal((await f.call(project, page + "/control", { run_id: ref.run_id, kind: "answer", pending_id: pending!.pending_id, pending_revision: pending!.pending_revision, answers: [{ question: 0, value: "标题" }] })).status, 200);
  await reaches("workbench.assistant-notice.completed");
});

test("a due request keeps its scheduled source on handover to a plugin executor", { timeout: 150_000 }, async t => {
  const f = await codingProductHost(t, async () => cogniaModelResponse("OK."), { memoryExtractAside: true });
  const project = f.project.project_id;
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { text: "Check the work", request_id: randomUUID(), scope: project });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const id = sent.body.work.work_id;
  const runtime = ensureSystemAgentService(f.host, f.home);
  await runtime.ready;
  const { service } = assistantServiceFor({ localHost: f.host, homeDirectory: f.home, agentHost: runtime.agentHost,
    agentReady: () => runtime.ready, projectTitle: async () => null, projectReference: testProjectReference(f.host, f.home), });
  const settled = async (rounds: number) => {
    let view: AssistantWorkView;
    for (const end = Date.now() + 60_000; Date.now() < end;) {
      view = await service.read(id);
      if (view.rounds.length === rounds && view.work.state === "completed") return view;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error("Executor did not finish: " + JSON.stringify(service.followUps.list(id).map(item => item.last)));
  };
  await settled(1);
  await service.dispatcher.handover(id, { to: { kind: "plugin", plugin_id: CODING }, mode: "discuss" });
  assert.equal(await service.notices.attachSchedule(), true);
  const text = "QUARTERLY_376 会議の記録を確認してください。", label = "定期確認_表示名_ONLY";
  const rule = homePrompts(f.home).inForce("system:assistant", "round.scheduled");
  const count = () => homePrompts(f.home).uses(rule.use.key).length;
  assert.equal(count(), 0);
  await service.followUps.save({ work_id: id, text, label, at: new Date(Date.now() + 500).toISOString() });
  const timed = (await settled(2)).rounds.at(-1)!;
  assert.equal(timed.executor, "plugin");
  assert.equal(timed.written_by, "host");
  assert.ok(timed.text.includes(label) && timed.text.includes(text));
  const request = f.requests.find(item => JSON.stringify(item.messages).includes(text));
  assert.ok(request);
  assert.ok(!JSON.stringify(request).includes(label));
  assert.equal(JSON.stringify(request.system).split(rule.body).length - 1, 1, "the registered source instruction belongs to the scheduled run");
  assert.equal(count(), 1);
  const manual = await f.call<AssistantSendResult>(project, "/api/assistant/send", { work_id: id, text: "PERSON_ORDINARY_374", request_id: randomUUID() }, "en");
  assert.equal(manual.status, 200, JSON.stringify(manual.body));
  await settled(3);
  const other = f.requests.find(item => JSON.stringify(item.messages).includes("PERSON_ORDINARY_374"));
  assert.ok(other && !JSON.stringify(other.system).includes(rule.body));
  assert.equal(count(), 1);
});

const provider = builtinPluginUuid("todo");
const organizer = `${provider}/todo-organizer`;
const editorial = allowedEditor("role-author");
const selectedRole = (id: string = randomUUID()) => [{ material_id: id, kind: "method", title: "整理",
  method: { kind: "role", plugin_id: provider, role_id: "organizer" }, explicit: true }];

for (const executor of ["assistant", "plugin"] as const) {
  test(`A role added to a running ${executor} belongs to the request that applies the supplement, never to a withdrawn one`, { timeout: 150_000 }, async t => {
    const gate = Promise.withResolvers<void>();
    const f = await codingProductHost(t, async (_, count) => {
      if (count === 1) await gate.promise;
      return cogniaModelResponse("Done.");
    }, { plugins: [CODING, provider], memoryExtractAside: true });
    const project = f.project.project_id;
    const send = (data: object, locale: "en" | "ja" | "zh") => f.call<AssistantSendResult>(project, "/api/assistant/send",
      { scope: project, request_id: randomUUID(), ...data }, locale);
    const register = homePrompts(f.home);
    const discard = "This material was withdrawn. 取り消し 🖋", keep = "Use the chosen edition. 包括最后一句。";
    const first = await send({ text: "Check the handoff.", ...(executor === "plugin" ? { executor: { kind: "plugin", plugin_id: CODING }, mode: "discuss" } : {}) }, "en");
    assert.equal(first.status, 200);
    const work_id = first.body.work.work_id;
    const path = `/api/assistant/works/${work_id}`;
    const read = async () => (await f.call<AssistantWorkView>(project, path)).body;
    try {
      await untilSetup(async () => f.requests[0], "first request in flight");
      register.save(organizer, discard, editorial);
      const remove = await send({ work_id, text: "Drop the first one.", materials: selectedRole() }, "ja");
      assert.equal(remove.status, 200);
      assert.equal(remove.body.outcome, "steered");
      const dropped = await untilSetup(async () => (await read()).rounds.at(-1)?.turns.find(turn => turn.steer)?.steer, "first steer");
      const withdrawn = await f.call(project, path + "/control", { kind: "withdraw", run_id: first.body.run_id, input_id: dropped.id });
      assert.equal(withdrawn.status, 200);
      register.save(organizer, keep, editorial);
      const next = await send({ work_id, text: "Apply the second one.", materials: selectedRole() }, "zh");
      assert.equal(next.status, 200);
      assert.equal(next.body.outcome, "steered");
      assert.equal(register.uses(organizer).length, 0);
      register.reset(organizer, editorial);
    } finally { gate.resolve(); }
    await untilSetup(async () => (await read()).work.state === "completed" ? true : undefined, "finished with a supplement");
    assert.ok(f.requests.slice(1).some(request => JSON.stringify(request.messages).includes(keep)));
    assert.ok(!f.requests.some(request => JSON.stringify(request.messages).includes(discard)));
    const base = executor === "assistant" ? `${ASSISTANT_PLUGIN_ID}/assistant-base` : `${CODING}/coding-base`;
    const uses = register.uses(organizer);
    assert.equal(uses.length, 1);
    assert.equal(uses[0]!.user_revision, 2);
    assert.equal(uses[0]!.call_id, register.uses(base)[0]!.call_id);
  });
}

// CUI-25: the browser hand-back and a page's own request reach a work Coding carries too; its round shows the page's sentence, only the model gets the rest.
test("words a page wrote show as written in a plugin's running round, without the selection sent along", { timeout: 150_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const f = await codingProductHost(t, async (_, count) => { if (count === 1) await gate.promise; return cogniaModelResponse("Done."); }, { memoryExtractAside: true });
  const project = f.project.project_id, text = "我把浏览器交还给你了";
  const send = (data: object) => f.call<AssistantSendResult>(project, "/api/assistant/send", { scope: project, request_id: randomUUID(), ...data }, "zh");
  try {
    const first = await send({ text: "看看登录", executor: { kind: "plugin", plugin_id: CODING }, mode: "discuss" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const work_id = first.body.work.work_id, session = (first.body.work.executor as { session_id: string }).session_id;
    await untilSetup(async () => f.requests[0], "first request in flight");
    const page = await send({ work_id, text, written_by: "page", context: { source: { surface: "notes" }, selection: { text: "SENT_BY_PAGE" }, captured_at: new Date().toISOString() } });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.outcome, "steered");
    gate.resolve();
    const read = async () => (await f.call<AssistantWorkView>(project, `/api/assistant/works/${work_id}`)).body;
    const done = await untilSetup(async () => { const view = await read(); return view.work.state === "completed" ? view : undefined; }, "finished with the page's words");
    assert.ok(f.requests.some(request => JSON.stringify(request.messages).includes("SENT_BY_PAGE")), "the model gets the selection");
    const said = (turns: readonly { kind: string; text: string; steer?: unknown }[]) => turns.filter(turn => turn.steer).map(turn => [turn.kind, turn.text]);
    assert.deepEqual(said(done.rounds.at(-1)!.turns), [["notice", text]], "the Assistant's page");
    const own = await f.call<{ runs: Array<{ turns: Array<{ kind: string; text: string; steer?: unknown }> }> }>(project, `/api/plugins/${CODING}/sessions/${session}`);
    assert.deepEqual(said(own.body.runs.at(-1)!.turns), [["notice", text]], "Coding's own page");
  } finally { gate.resolve(); }
});

test("A role handed to an executor at start keeps its original body and shares that agent call", { timeout: 150_000 }, async t => {
  const f = await codingProductHost(t, async () => cogniaModelResponse("Done."), { plugins: [CODING, provider], memoryExtractAside: true });
  const project = f.project.project_id;
  const register = homePrompts(f.home);
  await f.call(project, "/api/assistant/methods");
  const draft = "Keep all sources. 保留这句。✍";
  register.save(organizer, draft, editorial);
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", {
    text: "Check my handoff.", scope: project, executor: { kind: "plugin", plugin_id: CODING }, mode: "discuss",
    request_id: randomUUID(), materials: selectedRole("长标识".repeat(250) + "甲"),
  }, "ja");
  assert.equal(sent.status, 200);
  await untilSetup(async () => {
    const view = await f.call<AssistantWorkView>(project, `/api/assistant/works/${sent.body.work.work_id}`);
    assert.notEqual(view.body.work.state, "failed");
    return view.body.work.state === "completed" ? true : undefined;
  }, "executor finished");
  assert.ok(f.requests.some(request => JSON.stringify(request.messages).includes(draft)));
  const base = register.uses(`${CODING}/coding-base`);
  assert.equal(base.length, 1);
  assert.deepEqual(register.uses(organizer).map(use => use.call_id), [base[0]!.call_id]);
});

test("An executor reading a page of the person's request cannot charge a quoted role, only the supplied body", { timeout: 150_000 }, async t => {
  const tail = "Final sentence of the selected role. 最后一句。";
  const body = 'Quote "the title".\n'.repeat(4_100) + tail;
  let page: "original" | "role" = "original", calls = 0;
  const f = await codingProductHost(t, async request => {
    if (++calls === 1) {
      const task = [...roundPointers(JSON.stringify(request))].find(([id]) => id.startsWith("round-task-"));
      if (task) return cogniaScriptedResponse({ name: "read-round-text",
        input: { id: task[0], offset: page === "original" ? 0 : task[1] - 180, length: 180 } });
    }
    return cogniaModelResponse("Ready.");
  }, { plugins: [CODING, provider], memoryExtractAside: true });
  const project = f.project.project_id;
  const register = homePrompts(f.home);
  await f.call(project, "/api/assistant/methods");
  register.save(organizer, body, editorial);
  for (page of ["original", "role"] as const) {
    calls = 0;
    const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", {
      text: `The quoted part of my task: ${tail}`, scope: project, executor: { kind: "plugin", plugin_id: CODING }, mode: "discuss",
      request_id: randomUUID(), materials: selectedRole("🧩".repeat(240) + page),
    });
    assert.equal(sent.status, 200);
    await untilSetup(async () => {
      const view = await f.call<AssistantWorkView>(project, `/api/assistant/works/${sent.body.work.work_id}`);
      assert.notEqual(view.body.work.state, "failed");
      return view.body.work.state === "completed" ? true : undefined;
    }, "executor reading by page");
    assert.ok(calls >= 2, "a follow-up received the requested page");
    const received = String(toolField(f.requests.at(-1)!.messages, "text"));
    assert.ok(received.includes(tail), page);
    assert.equal(received.includes("The quoted part"), page === "original");
    assert.equal(register.uses(organizer).length, page === "role" ? 1 : 0);
  }
  assert.equal(register.uses(organizer)[0]!.call_id, register.uses(`${CODING}/coding-base`)[0]!.call_id);
});

test("MLN-33 work Coding does for the Assistant is on the line once: what it asks, what runs there and what the Home lists", { timeout: 150_000 }, async t => {
  let turn = 0;
  const f = await codingProductHost(t, async () => {
    turn++;
    return turn === 1 ? cogniaScriptedResponse({ name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: "哪一处？" }] } })
      : turn === 2 ? cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["--version"] } }) : cogniaModelResponse("改好了。");
  }, { memoryExtractAside: true }), project = f.project.project_id;
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { text: "把登录改到新接口", request_id: randomUUID(), scope: project, executor: { kind: "plugin", plugin_id: CODING }, mode: "execute" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const work_id = sent.body.work.work_id, state = async () => (await f.call<AssistantWorkView>(project, `/api/assistant/works/${work_id}`)).body.work.state;
  const reaches = async (wanted: string) => { let now: unknown; for (const end = Date.now() + 40_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 40))) if ((now = await state()) === wanted) return; assert.equal(now, wanted); };
  const session = { kind: "coding_session", id: (sent.body.work.executor as { session_id: string }).session_id };
  /** What Coding reports of the same session, and what is left of both once each thing is told by one. */
  const line = async () => {
    const { line } = (await f.call<{ line: WorkLineReadResult }>(project, "/api/attention")).body, one = ({ id }: { id: string }) => id === work_id ? "assistant" : id === session.id ? "coding" : id;
    const { tasks, events } = toldOnce({ tasks: line.table.tasks, events: line.events }), asks = (rows: readonly { waiting: boolean; subject: { id: string } }[]) => rows.filter(row => row.waiting).map(row => one(row.subject)).sort();
    assert.deepEqual(line.table.tasks.find(row => row.subject.id === work_id)?.carried_in, { ...session, plugin_id: CODING });
    return { reported: asks(line.table.tasks), told: asks(tasks), events: events.filter(event => event.wing !== "done").map(event => one(event.subject)), home: asks((await hostBackgroundTasks(f.host)).tasks) };
  };
  const once = { reported: ["assistant", "coding"], told: ["assistant"], events: ["assistant"], home: ["assistant"] };
  await reaches("waiting-input");
  assert.deepEqual(await line(), once, "a question");
  const page = `/api/plugins/${CODING}/sessions/${session.id}`;
  const { ref, awaiting_input: [pending] } = (await f.call<{ runs: AgentRunView[] }>(project, page)).body.runs.at(-1)!;
  assert.equal((await f.call(project, page + "/control", { run_id: ref.run_id, kind: "answer", pending_id: pending!.pending_id, pending_revision: pending!.pending_revision, answers: [{ question: 0, value: "标题" }] })).status, 200);
  await reaches("waiting-review");
  // Coding says so of its own accord, a moment before the Assistant or after it.
  await untilPasses(async () => assert.deepEqual(await line(), once, "an approval"), { timeout: 20_000 });
});

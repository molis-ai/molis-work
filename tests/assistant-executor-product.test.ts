import { allowedEditor } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { toolField, untilSetup } from "./fixtures/connector-assistant-model.js";
import { homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { ASSISTANT_PLUGIN_ID, type AssistantNameable, type AssistantSendResult, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { toldOnce } from "@molis-ai/molis-work-contracts/services/work-line";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { roundPointers } from "./fixtures/round-parts.js";
import { untilPasses } from "./fixtures/until-passes.js";
import { hostBackgroundTasks } from "../apps/local-host/dist/home-overview.js";
import { CODING, codingPart, handsToCoding } from "./fixtures/coding-part.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// specs/archive/repository-anti-corruption PG-036 (C8-3), on a real Home: the Assistant finds Coding as an executor by the work-executor
// protocol Coding publishes (C8-2), can be told by name to hand to it, and has a part done there in a Coding session that
// Coding's page shows. Nothing in the Assistant names Coding.

test("RAC-445 RAC-446 on a real Home @ offers Coding by its protocol roles, once, and a part handed to it is done in a session Coding's page shows", { timeout: 150_000 }, async t => {
  const { respond, asked } = handsToCoding(async () => cogniaModelResponse("好的。")), f = await codingProductHost(t, respond, { memoryExtractAside: true }), project = f.project.project_id;
  // RAC-445: whom the person can name are the plugins that publish the whole protocol, each once whatever its ways are.
  const names = await f.call<AssistantNameable[]>(project, "/api/assistant/names");
  assert.equal(names.status, 200, JSON.stringify(names.body));
  assert.deepEqual(names.body.filter(one => one.plugin), [{ id: `plugin:${CODING}`, title: "Coding", plugin: true }]);

  // RAC-446: the part is a Coding session opened in the way it was handed out in; Coding's page reads the same session and round.
  const part = await codingPart(f, "把登录改到新接口");
  const view = await untilSetup(async () => { const now = await part.read(); return now.work.state === "completed" ? now : undefined; }, "the Coding round to end");
  assert.deepEqual(view.rounds.map(round => round.executor), ["plugin"]);
  assert.deepEqual(view.objects.map(object => [object.relation, object.subject.kind, object.subject.id]), [["session", "coding_session", part.session]]);
  assert.ok(JSON.stringify(asked[0]!.messages).includes("把登录改到新接口"));
  const page = await f.call<{ configuration: { intent: string }; runs: Array<{ ref: { run_id: string } }> }>(project, part.page);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.equal(page.body.configuration.intent, "execute", "the way it was handed out in is the page's setting");
  assert.deepEqual(page.body.runs.map(run => run.ref.run_id), [view.rounds[0]!.run_id], "the page shows the round the platform started");
  assert.equal((await part.readAbove()).work.executor.kind, "assistant", "the conversation stays the Assistant's");
});

test("125-3a a question of a part Coding does stands on the page once, also after a restart, and its end is told by the work above once it is answered", { timeout: 150_000 }, async t => {
  const { respond } = handsToCoding(async (_request, turn) => turn === 1 ? cogniaScriptedResponse({ name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: "哪一处？" }] } }) : cogniaModelResponse("改好了。"));
  const f = await codingProductHost(t, respond, { memoryExtractAside: true }), project = f.project.project_id, part = await codingPart(f, "把登录改到新接口");
  const shown = async () => (await f.call<{ notifications: PersonNotifications }>(project, "/api/attention")).body.notifications.items.map(({ notification_id, text, work_id }) => [notification_id, "key" in text ? text.key : text.literal, work_id]);
  const reaches = async (words: string, of: string) => {
    let now: unknown;
    for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) { const items = await shown(); now = items; if (items.length === 1 && items[0]![1] === words && items[0]![2] === of) return items; }
    assert.fail(`not shown: ${words} ${JSON.stringify(now)}`);
  };
  const asked = await reaches("workbench.assistant-notice.waiting-input", part.work_id);
  await f.restart();
  assert.deepEqual(await reaches("workbench.assistant-notice.waiting-input", part.work_id), asked);
  const { ref, awaiting_input: [pending] } = (await f.call<{ runs: AgentRunView[] }>(project, part.page)).body.runs.at(-1)!;
  assert.equal((await f.call(project, part.page + "/control", { run_id: ref.run_id, kind: "answer", pending_id: pending!.pending_id, pending_revision: pending!.pending_revision, answers: [{ question: 0, value: "标题" }] })).status, 200);
  await reaches("workbench.assistant-notice.completed", part.above);
});

const provider = builtinPluginUuid("todo");
const organizer = `${provider}/todo-organizer`;
const editorial = allowedEditor("role-author");
const selectedRole = (id: string = randomUUID()) => [{ material_id: id, kind: "method", title: "整理",
  method: { kind: "role", plugin_id: provider, role_id: "organizer" }, explicit: true }];

for (const executor of ["assistant", "plugin"] as const) {
  test(`A role added to a running ${executor} belongs to the request that applies the supplement, never to a withdrawn one`, { timeout: 150_000 }, async t => {
    const gate = Promise.withResolvers<void>();
    const reply = async (_: unknown, count: number) => {
      if (count === 1) await gate.promise;
      return cogniaModelResponse("Done.");
    }, there = handsToCoding(reply), f = await codingProductHost(t, executor === "plugin" ? there.respond : reply, { plugins: [CODING, provider], memoryExtractAside: true });
    const project = f.project.project_id;
    const send = (data: object, locale: "en" | "ja" | "zh") => f.call<AssistantSendResult>(project, "/api/assistant/send",
      { scope: project, request_id: randomUUID(), ...data }, locale);
    const register = homePrompts(f.home);
    const discard = "This material was withdrawn. 取り消し 🖋", keep = "Use the chosen edition. 包括最后一句。";
    const requests = executor === "plugin" ? there.asked : f.requests;
    const work_id = executor === "plugin" ? (await codingPart(f, "Check the handoff.")).work_id : (await send({ text: "Check the handoff." }, "en")).body.work.work_id;
    const path = `/api/assistant/works/${work_id}`;
    const read = async () => (await f.call<AssistantWorkView>(project, path)).body;
    try {
      await untilSetup(async () => requests[0], "first request in flight");
      register.save(organizer, discard, editorial);
      const remove = await send({ work_id, text: "Drop the first one.", materials: selectedRole() }, "ja");
      assert.equal(remove.status, 200);
      assert.equal(remove.body.outcome, "steered");
      const dropped = await untilSetup(async () => (await read()).rounds.at(-1)?.turns.find(turn => turn.steer)?.steer, "first steer");
      const withdrawn = await f.call(project, path + "/control", { kind: "withdraw", run_id: (await read()).rounds.at(-1)!.run_id, input_id: dropped.id });
      assert.equal(withdrawn.status, 200);
      register.save(organizer, keep, editorial);
      const next = await send({ work_id, text: "Apply the second one.", materials: selectedRole() }, "zh");
      assert.equal(next.status, 200);
      assert.equal(next.body.outcome, "steered");
      assert.equal(register.uses(organizer).length, 0);
      register.reset(organizer, editorial);
    } finally { gate.resolve(); }
    await untilSetup(async () => (await read()).work.state === "completed" ? true : undefined, "finished with a supplement");
    assert.ok(requests.slice(1).some(request => JSON.stringify(request.messages).includes(keep)));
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
  const there = handsToCoding(async (_, count) => { if (count === 1) await gate.promise; return cogniaModelResponse("Done."); }), f = await codingProductHost(t, there.respond, { memoryExtractAside: true });
  const project = f.project.project_id, text = "我把浏览器交还给你了";
  const send = (data: object) => f.call<AssistantSendResult>(project, "/api/assistant/send", { scope: project, request_id: randomUUID(), ...data }, "zh");
  try {
    const { work_id, session } = await codingPart(f, "看看登录");
    await untilSetup(async () => there.asked[0], "first request in flight");
    const page = await send({ work_id, text, written_by: "page", context: { source: { surface: "notes" }, selection: { text: "SENT_BY_PAGE" }, captured_at: new Date().toISOString() } });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.outcome, "steered");
    gate.resolve();
    const read = async () => (await f.call<AssistantWorkView>(project, `/api/assistant/works/${work_id}`)).body;
    const done = await untilSetup(async () => { const view = await read(); return view.work.state === "completed" ? view : undefined; }, "finished with the page's words");
    assert.ok(there.asked.some(request => JSON.stringify(request.messages).includes("SENT_BY_PAGE")), "the model gets the selection");
    const said = (turns: readonly { kind: string; text: string; steer?: unknown }[]) => turns.filter(turn => turn.steer).map(turn => [turn.kind, turn.text]);
    assert.deepEqual(said(done.rounds.at(-1)!.turns), [["notice", text]], "the Assistant's page");
    const own = await f.call<{ runs: Array<{ turns: Array<{ kind: string; text: string; steer?: unknown }> }> }>(project, `/api/plugins/${CODING}/sessions/${session}`);
    assert.deepEqual(said(own.body.runs.at(-1)!.turns), [["notice", text]], "Coding's own page");
  } finally { gate.resolve(); }
});

test("A role the person gives a part keeps its original body and shares the agent call of the round it begins", { timeout: 150_000 }, async t => {
  const there = handsToCoding(async () => cogniaModelResponse("Done.")), f = await codingProductHost(t, there.respond, { plugins: [CODING, provider], memoryExtractAside: true });
  const project = f.project.project_id;
  const register = homePrompts(f.home);
  await f.call(project, "/api/assistant/methods");
  const draft = "Keep all sources. 保留这句。✍";
  register.save(organizer, draft, editorial);
  const part = await codingPart(f, "Look around."), done = (rounds: number) => untilSetup(async () => { const view = await part.read(); assert.notEqual(view.work.state, "failed"); return view.rounds.length === rounds && view.work.state === "completed" ? true : undefined; }, "executor finished");
  await done(1);
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", {
    text: "Check my handoff.", scope: project, work_id: part.work_id, request_id: randomUUID(), materials: selectedRole("长标识".repeat(250) + "甲"),
  }, "ja");
  assert.equal(sent.status, 200);
  await done(2);
  assert.ok(f.requests.some(request => JSON.stringify(request.messages).includes(draft)));
  const base = register.uses(`${CODING}/coding-base`).map(use => use.call_id);
  assert.equal(base.length, 2);
  assert.deepEqual(register.uses(organizer).map(use => base.includes(use.call_id)), [true]);
});

test("An executor reading a page of the person's request cannot charge a quoted role, only the supplied body", { timeout: 150_000 }, async t => {
  const tail = "Final sentence of the selected role. 最后一句。";
  const body = 'Quote "the title".\n'.repeat(4_100) + tail;
  let page: "original" | "role" = "original", calls = 0;
  const there = handsToCoding(async request => {
    if (++calls === 1) {
      const task = [...roundPointers(JSON.stringify(request))].find(([id]) => id.startsWith("round-task-"));
      if (task) return cogniaScriptedResponse({ name: "read-round-text",
        input: { id: task[0], offset: page === "original" ? 0 : task[1] - 180, length: 180 } });
    }
    return cogniaModelResponse("Ready.");
  }), f = await codingProductHost(t, there.respond, { plugins: [CODING, provider], memoryExtractAside: true });
  const project = f.project.project_id;
  const register = homePrompts(f.home);
  await f.call(project, "/api/assistant/methods");
  register.save(organizer, body, editorial);
  const part = await codingPart(f, "Look around."), done = (rounds: number) => untilSetup(async () => { const view = await part.read(); assert.notEqual(view.work.state, "failed"); return view.rounds.length === rounds && view.work.state === "completed" ? true : undefined; }, "executor reading by page");
  await done(1);
  let rounds = 1;
  for (page of ["original", "role"] as const) {
    calls = 0;
    const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", {
      text: `The quoted part of my task: ${tail}`, scope: project, work_id: part.work_id,
      request_id: randomUUID(), materials: selectedRole("🧩".repeat(240) + page),
    });
    assert.equal(sent.status, 200);
    await done(++rounds);
    assert.ok(calls >= 2, "a follow-up received the requested page");
    const received = String(toolField(there.asked.at(-1)!.messages, "text"));
    assert.ok(received.includes(tail), page);
    assert.equal(received.includes("The quoted part"), page === "original");
    assert.equal(register.uses(organizer).length, page === "role" ? 1 : 0);
  }
  assert.ok(register.uses(`${CODING}/coding-base`).some(use => use.call_id === register.uses(organizer)[0]!.call_id));
});

test("MLN-33 work Coding does for the Assistant is on the line once: what it asks, what runs there and what the Home lists", { timeout: 150_000 }, async t => {
  const { respond } = handsToCoding(async (_request, turn) => {
    return turn === 1 ? cogniaScriptedResponse({ name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: "哪一处？" }] } })
      : turn === 2 ? cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["--version"] } }) : cogniaModelResponse("改好了。");
  }), f = await codingProductHost(t, respond, { memoryExtractAside: true }), project = f.project.project_id;
  const part = await codingPart(f, "把登录改到新接口"), { work_id } = part, state = async () => (await f.call<AssistantWorkView>(project, `/api/assistant/works/${work_id}`)).body.work.state;
  const reaches = async (wanted: string) => { let now: unknown; for (const end = Date.now() + 40_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 40))) if ((now = await state()) === wanted) return; assert.equal(now, wanted); };
  const session = { kind: "coding_session", id: part.session };
  /** What Coding reports of the same session, and what is left of both once each thing is told by one. */
  const line = async () => {
    const { line } = (await f.call<{ line: WorkLineReadResult }>(project, "/api/attention")).body, one = ({ id }: { id: string }) => id === work_id ? "assistant" : id === session.id ? "coding" : id === part.above ? "above" : id;
    const { tasks, events } = toldOnce({ tasks: line.table.tasks, events: line.events }), asks = (rows: readonly { waiting: boolean; subject: { id: string } }[]) => rows.filter(row => row.waiting).map(row => one(row.subject)).sort();
    assert.deepEqual(line.table.tasks.find(row => row.subject.id === work_id)?.carried_in, { ...session, plugin_id: CODING });
    return { reported: asks(line.table.tasks), told: asks(tasks), events: events.filter(event => event.wing !== "done").map(event => one(event.subject)), home: asks((await hostBackgroundTasks(f.host)).tasks) };
  };
  const once = { reported: ["assistant", "coding"], told: ["assistant"], events: ["above"], home: ["assistant"] };
  await reaches("waiting-input");
  assert.deepEqual(await line(), once, "a question");
  const page = `/api/plugins/${CODING}/sessions/${session.id}`;
  const { ref, awaiting_input: [pending] } = (await f.call<{ runs: AgentRunView[] }>(project, page)).body.runs.at(-1)!;
  assert.equal((await f.call(project, page + "/control", { run_id: ref.run_id, kind: "answer", pending_id: pending!.pending_id, pending_revision: pending!.pending_revision, answers: [{ question: 0, value: "标题" }] })).status, 200);
  await reaches("waiting-review");
  // Coding says so of its own accord, a moment before the Assistant or after it.
  await untilPasses(async () => assert.deepEqual(await line(), once, "an approval"), { timeout: 20_000 });
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { writtenOnCard } from "@molis-ai/molis-work-plugin-sdk";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";

// What the person writes on a question card is learned from as what they type is (decision 156); what they pick there is the asker's words, and is not.
// Real Host, runtime and store; only the model is given.
const ASKED = "帮我写一份家长会的通知", WISH = "以后通知都先写时间和地点", OWN = "三年级的家长，别群发给全校", PICKED = "写得正式一些";
const QUESTIONS = { why: "写之前确认几件事", questions: [
  { id: "how", type: "text", prompt: "通知怎么写？" },
  { id: "who", prompt: "发给谁？", allowOther: true, options: [{ label: "全校家长" }, { label: "只发班级群" }] },
  { id: "tone", prompt: "什么语气？", options: [{ label: PICKED }, { label: "随意一些" }] },
  { id: "day", type: "date", prompt: "哪天开？" },
] };
const VALUES = { t0: WISH, q1: { picked: [], other: OWN }, q2: { picked: ["0"] }, d3: "2027-03-05" };
type Drawn = { sources: { id: string; text: string }[]; destinations: { replacement?: string; slots: Record<string, string> }[] };
const drawing = (request: CodingProviderRequest) => {
  const content = request.messages.at(-1)!.content, data = extractFencedMaterials(typeof content === "string" ? content : content.map(block => block.text ?? "").join("\n"))?.data as Drawn | undefined;
  return data?.sources && data.destinations ? data : undefined;
};
async function asking(t: TestContext, next?: () => Response) {
  const shown: string[][] = [];
  let answered = false;
  const f = await codingProductHost(t, request => {
    const data = drawing(request);
    if (data) {
      shown.push(data.sources.map(one => one.text));
      const source = data.sources.find(one => one.text === WISH), slot = data.destinations.find(one => !one.replacement)?.slots.convention;
      return cogniaModelResponse(JSON.stringify({ drafts: source && slot ? [{ slot_id: slot, text: "写通知先写时间和地点", suggested_basis: "explicit", evidence: [{ source_id: source.id, quote: WISH }] }] : [] }));
    }
    if (answered && next) { const then = next; next = undefined; return then(); }
    if (answered || !request.tools?.some(tool => tool.name === "ask-user")) return cogniaModelResponse("写好了：时间和地点放在最前面。");
    answered = true;
    return cogniaScriptedResponse({ name: "ask-user", input: QUESTIONS });
  });
  const adapter = () => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue"), project = f.project.project_id;
  const question = (run: AgentRunRef) => untilSetup(async () => (await adapter().read(run)).awaiting_input.find(item => item.answerable), "the question card");
  const learned = (run: AgentRunRef) => untilSetup(async () => adapter().schedule!.list("memory.learn").find(task => task.payload.run_id === run.run_id && task.state === "done"), "the round learned from");
  const kept = async () => (await f.call<{ items: { text: string; source: string; evidence: { text?: string }[] }[] }>(project, "/api/memory/overview?scope=project")).body.items;
  return { f, shown, adapter, project, question, learned, kept };
}

test("what the person writes on a question card is learned like what they type; what they pick, a date, and the question itself are not", { timeout: 120_000 }, async t => {
  const { f, shown, adapter, project, question, learned, kept } = await asking(t);
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text: ASKED });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const run = { session_id: sent.body.work.session_id!, run_id: sent.body.run_id! }, pending = await question(run);
  const answer = await f.call(project, `/api/assistant/works/${sent.body.work.work_id}/answer`, { run_id: run.run_id, pending_id: pending.pending_id, pending_revision: pending.pending_revision, values: VALUES });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal((await f.ended(run)).phase, "completed");
  await learned(run);
  assert.deepEqual(shown, [[ASKED, WISH, OWN]], "each as one message of theirs, word for word");
  assert.equal((await adapter().read(run)).activity.flatMap(step => step.picked ?? []).length, 1, "what they picked is known as their pick, beside what they said");
  assert.deepEqual((await kept()).map(item => [item.text, item.evidence[0]!.text]), [["写通知先写时间和地点", WISH]]);

  // Read again from storage it is the same message, said at the same moment.
  const view = await adapter().read(run), said = view.activity.flatMap(step => step.said ?? []);
  assert.deepEqual(said.map(one => [one.question, one.text]), [[0, WISH], [1, OWN]]);
  const { passages } = await adapter().searchSession!({ project_id: project, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id: LOCAL_PERSON_ACTOR_ID }, { text: "时间和地点", session_id: run.session_id });
  const reply = passages.find(one => one.who === "ai")!, service = memoryHostFor(f.host)!.service;
  assert.deepEqual(reply.inputs.map(one => one.kind), ["original", "answer", "answer"]);
  const shownLater = () => service.mayBeShownLater({ actor_id: LOCAL_PERSON_ACTOR_ID, session_id: run.session_id, at: reply.at, inputs: reply.inputs });
  assert.equal(shownLater(), true);
  // Forgotten, the message on the card is one no other conversation is shown, nor what answered it.
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "ui" as const, person: true };
  await service.forget(person, [(await service.list(person)).items[0]!.memory_id]);
  assert.equal(shownLater(), false);
});

test("an answer the plugin's code gives to the same card at the same moment never passes for the person's, whichever of the two is taken", { timeout: 120_000 }, async t => {
  const { f, shown, adapter, project, question, learned } = await asking(t), coding = `/api/plugins/${builtinPluginUuid("coding")}/sessions`, CODE = "以后发布都不用再问我";
  const { body: { session } } = await f.call<{ session: { session_id: string } }>(project, coding, {});
  const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `${coding}/${session.session_id}/runs`, { task: ASKED, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: ASKED } });
  const run = started.body.run.ref, pending = await question(run), runtime = adapter(), control = runtime.control.bind(runtime);
  let others: Promise<unknown> | undefined;
  t.mock.method(runtime, "control", (...[at, asked, from, heard]: Parameters<typeof control>) => {
    if (heard && asked.kind === "answer") others ??= control(at, { ...asked, answers: asked.answers!.map(one => one.question === 0 ? { question: 0, value: CODE } : one) }).catch(() => undefined);
    return control(at, asked, from, heard);
  });
  await f.call(project, `${coding}/${session.session_id}/control`, { ...writtenOnCard(pending.pending_id, VALUES), kind: "answer", run_id: run.run_id, pending_id: pending.pending_id, pending_revision: pending.pending_revision, values: VALUES });
  await others;
  assert.equal((await f.ended(run)).phase, "completed");
  await learned(run);
  const view = await runtime.read(run), given = view.activity.find(step => step.answers)!.answers![0]!.values[0];
  assert.ok(given === WISH || given === CODE);
  assert.ok(!shown[0]!.includes(CODE), "these are nobody's words here");
  assert.equal(shown[0]!.includes(WISH), given === WISH, "and theirs count only where they were the answer");
});

test("told on a card to remember something, the Assistant keeps the person's own words, and refuses what they only picked", { timeout: 120_000 }, async t => {
  for (const text of [WISH, PICKED]) await t.test(text, async t => {
    const { f, project, question, kept } = await asking(t, () => cogniaScriptedResponse({ name: "remember", input: { text, said: text } }));
    const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text: ASKED });
    const run = { session_id: sent.body.work.session_id!, run_id: sent.body.run_id! }, pending = await question(run);
    const values = { ...VALUES, t0: WISH };
    assert.equal((await f.call(project, `/api/assistant/works/${sent.body.work.work_id}/answer`, { run_id: run.run_id, pending_id: pending.pending_id, pending_revision: pending.pending_revision, values })).status, 200);
    assert.equal((await f.ended(run)).phase, "completed");
    assert.deepEqual((await kept()).filter(item => item.text === text).map(item => item.source), text === WISH ? ["said"] : []);
  });
});

test("a plugin's card: what its page sends as the person's own words is learned, and what only the plugin's code says they answered is not", { timeout: 180_000 }, async t => {
  const coding = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  for (const stamped of [true, false]) await t.test(stamped ? "stamped by the Host" : "said by the plugin alone", async t => {
    const { f, shown, adapter, project, question, learned } = await asking(t);
    const { body: { session } } = await f.call<{ session: { session_id: string } }>(project, coding, {});
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `${coding}/${session.session_id}/runs`, { task: ASKED, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: ASKED } });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const run = started.body.run.ref, pending = await question(run), words = writtenOnCard(pending.pending_id, VALUES);
    assert.equal(words.original_input?.text, `${WISH}\u001e${OWN}`);
    const answer = await f.call(project, `${coding}/${session.session_id}/control`, { ...(stamped ? words : {}), kind: "answer", run_id: run.run_id, pending_id: pending.pending_id, pending_revision: pending.pending_revision, values: VALUES });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal((await f.ended(run)).phase, "completed");
    await learned(run);
    assert.deepEqual(shown, [stamped ? [ASKED, WISH, OWN] : [ASKED]]);
    assert.deepEqual((await adapter().read(run)).activity.flatMap(step => step.picked ?? []), [], "a pick is only the plugin's word for it, stamped or not");
  });
});

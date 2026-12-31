/**
 * 115-LT-03a: a write that left this machine and whose answer never came. Nobody knows whether it happened, so nothing of the conversation's
 * whole tree writes or hands anything out until the person says which it was; looking goes on, they are heard, and the write is never made again.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentStartInput, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { AgentReviewQueue, reviewText } from "@molis-ai/molis-work-service-agent-host";
import { createRoundState, restoreReviewHistory, saidSinceLastRound } from "@molis-ai/molis-work-service-agent-host/testing";
import { finishSteps } from "./fixtures/board-report.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { agentPrompt, bodiesOf, declarationsOf } from "./fixtures/agent-prompts.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { mailDesk } from "./fixtures/mail-desk.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";

type Who = "Coding" | "the Assistant";
type Said = string | { name: string; input: object };
type Step = Said | ((request: CodingProviderRequest) => Said);

type Row = { request: { review_id: string }; receipt: { status: string; holds_session?: string; effect_uncertain?: unknown; effect_settled: boolean; effect_error: unknown; reconciliation?: { actor_id: string } } };
type Cut = { run_id: string; version: number; can_close: boolean; operations: { outcome: string }[]; blockers: string[]; subagent?: object };

const OFFICE = "7f2b9d04-3c6a-4e58-9b17-2d8e5a0c4f63";
/** A plugin with an AI of its own, which another conversation's AI has a piece of work done by. */
function office(): PluginDefinition {
  const prompts = [agentPrompt("clerk", "You work at the office.")], begin: ActionDefinition = { capability_id: "office.begin", operation: "command", action: { title: "Have a letter sent", description: "Have the office send a letter", kind: "operation", effect: "local_write", scope: "project",
    audiences: ["user", "agent"], permissions: ["agent:run"], subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object" }, output_schema: { type: "object" } } };
  return { manifest: { plugin_uuid: OFFICE, name: "Office", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    permissions: [{ permission: "agent:run", reason: "Have letters sent" }], actions: [begin], prompts: declarationsOf(prompts), agent: { roles: [{ role_id: "clerk", name: "Clerk", execution: "operate", prompts: ["clerk"], host_tools: ["ask-user"] }] } }, prompt_bodies: bodiesOf(prompts),
    async start(context) { return { actions: [{ ...begin, handle: async (_caller, input) => context.services!.agents!.start(input as PluginAgentStartInput) }] }; } };
}

async function world(t: TestContext, who: Who, more: PluginDefinition[] = []) {
  const mail = mailDesk(), script: Step[] = [], requests: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, request => {
    if (!JSON.stringify(request.tools ?? []).includes('"name":"read-round-text"')) return cogniaModelResponse("{}");
    if (JSON.stringify(request.system ?? "").includes("You work at the office.")) return cogniaScriptedResponse(mail.call("desk.send", { text: "The hall opens at nine." }));
    requests.push(request);
    const step = script.shift() ?? "Not in the script.", next = typeof step === "function" ? step(request) : step;
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, pluginFixtures: { project: [mail.definition, ...more] } });
  const project = f.project.project_id, coding = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const system = () => ensureSystemAgentService(f.host, f.home).agentHost;
  let id = who === "Coding" ? (await f.call<{ session: { session_id: string } }>(project, coding, {})).body.session.session_id : undefined, runtime = "";
  const until = async <T>(what: string, look: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> => {
    for (const end = Date.now() + 20_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) { const value = await look(); if (value !== undefined && value !== false) return value; }
    throw new Error(`Never came: ${what}`);
  };
  const latest = async () => (await system().adapter("prologue").readSession({ runtime_id: "prologue", session_id: runtime })).latest_run;
  const w = { f, mail, requests, project, until,
    /** The round these words began, read once it is over. */
    async say(text: string, ...steps: Step[]) {
      script.push(...steps);
      const from = requests.length, got = who === "Coding"
        ? await f.call<{ run?: { ref: { run_id: string } }; error?: string }>(project, `${coding}/${id}/runs`, { task: text, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" })
        : await f.call<{ work?: { work_id: string }; error?: string }>(project, "/api/assistant/send", { text, request_id: randomUUID(), workspace_id: f.workspaceId, ...(id ? { work_id: id } : {}) });
      assert.equal(got.status, 200, JSON.stringify(got.body));
      if ("work" in got.body && got.body.work) id = got.body.work.work_id;
      runtime = who === "Coding" ? (await f.call<{ session: { runtime_session_id: string } }>(project, `${coding}/${id}`)).body.session.runtime_session_id
        : (await f.call<{ work: { session_id: string } }>(project, `/api/assistant/works/${id}`)).body.work.session_id;
      return { over: () => until(`the end of "${text}"`, async () => { const run = await latest(); return !script.length && requests.length > from && run?.ended_at ? run : undefined; }), from };
    },
    /** The round after `run` that begins with nobody's words, read once it is over. */
    goesOn(run: AgentRunRef, ...steps: Step[]) {
      script.push(...steps);
      return until("the round after it", async () => { const last = await latest(); return last?.ended_at && last.ref.run_id !== run.run_id ? system().adapter("prologue").read(last.ref) : undefined; });
    },
    phase: async (run: AgentRunRef) => (await system().adapter("prologue").read(run)).phase,
    /** What the model was answered to the calls it made since. */
    answers: (from: number) => JSON.stringify(requests.slice(from).map(request => request.messages.at(-1))),
    session: () => runtime,
    async allowAll() { for (const card of system().reviews.list(project, "pending")) await system().reviews.respond({ review_id: card.review_id, version: card.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" }); },
    /** The one card there is, answered. */
    async allow() {
      const card = await until("a card", () => system().reviews.list(project, "pending")[0]);
      await system().reviews.respond({ review_id: card.review_id, version: card.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    },
    async cards(session = runtime) {
      const { status, body } = await f.call<{ reviews: Row[]; html: string }>(project, `/api/agent/reviews?run_session_id=${encodeURIComponent(session)}`);
      assert.equal(status, 200, JSON.stringify(body));
      return { open: body.reviews.filter(row => row.receipt.effect_uncertain), all: body.reviews, html: body.html };
    },
    answer: (review_id: string, action: string) => f.call<{ view?: { receipt: Row["receipt"] }; code?: string }>(project, "/api/agent/reviews/recovery", { review_id, action }),
    unsettled: async () => (await f.call<{ unsettled_writes?: { html: string }[] }>(project, `/api/assistant/works/${id}`)).body.unsettled_writes,
    /** The round as the page reads it. */
    round: async (run_id: string) => (await f.call<AssistantWorkView>(project, `/api/assistant/works/${id}`, undefined, "zh")).body.rounds.find(round => round.run_id === run_id)!,
    /** The rounds a restart cut off, and the person's closing of one. */
    recovery: async () => who === "Coding" ? (await f.call<{ runs: Cut[] }>(project, `${coding}/${id}/recovery`)).body.runs
      : (await f.call<{ rounds: Cut[] }>(project, `/api/assistant/works/${id}/recovery`)).body.rounds,
    async close({ run_id, version }: Cut) {
      const got = who === "Coding" ? await f.call(project, `${coding}/${id}/runs/${run_id}/recover`, { expected_version: version })
        : await f.call(project, `/api/assistant/works/${id}/recovery`, { run_id, version });
      assert.equal(got.status, 200, JSON.stringify(got.body));
    },
    /** What the person was told of it, but for what waits for their yes. */
    told: () => w.toldOf().map(({ key }) => key),
    toldOf: () => (withPersonNotices(f.home, false, ({ all }) => all.current().map(({ key, content: { text } }) => ({ key, words: (text as { key?: string }).key }))) ?? []).filter(({ key }) => !key.startsWith("review:")),
    /** As its list has it. */
    listed: async () => who === "Coding" ? (await f.call<{ sessions: { session_id: string; state: string }[] }>(project, coding.replace(/sessions$/u, "state"))).body.sessions.find(({ session_id }) => session_id === id)!.state
      : (await f.call<{ items: { work_id: string; state: string }[] }>(project, "/api/assistant/works")).body.items.find(({ work_id }) => work_id === id)!.state,
    /** What the person sees of the conversation in its list. */
    state: async () => who === "Coding" ? (await f.call<{ session: { state: string } }>(project, `${coding}/${id}`)).body.session.state
      : (await f.call<{ work: { state: string } }>(project, `/api/assistant/works/${id}`)).body.work.state,
  };
  return w;
}

const WAITS = { Coding: "reconcile-required", "the Assistant": "needs-check" };

for (const who of ["Coding", "the Assistant"] as const) test(`${who}: a letter of the work its AI had a plugin do, that nobody knows was sent, is asked about there as well and holds it there, until the person says; they are told once`, { timeout: 120_000 }, async t => {
  const w = await world(t, who, [office()]), round = await w.say("Have the letter sent.", { name: "change-capability", input: { capability_id: "office.begin", provider_id: OFFICE, input: { request_id: "one", title: "Letter", task: "Send the letter.", role: "clerk" } } }, "Asked for.");
  await w.until("the letter to leave", async () => { await w.allowAll(); return w.mail.sent.length > 0; });
  await round.over();
  await w.until("the conversation to wait for their word", async () => await w.state() === WAITS[who]);
  assert.equal(await w.listed(), WAITS[who], "in the list as well");
  const { open: [card, ...others], html } = await w.cards();
  assert.deepEqual([others, card!.receipt.holds_session === w.session()], [[], false], "the one card, of the work");
  assert.match(html, /data-review-said="happened"/u);
  if (who === "the Assistant") {
    const [asked, ...rest] = (await w.unsettled())!;
    assert.equal(rest.length, 0);
    assert.match(asked!.html, /The hall opens at nine/u);
  }
  const told = await w.until("them to be told", () => { const keys = w.told(); return keys.some(key => key.includes(card!.receipt.holds_session!) || /look-first|failed|needs-check/u.test(key)) && keys; });
  assert.equal((await w.answer(card!.request.review_id, "not-happened")).status, 200);
  for (const state of [await w.state(), await w.listed()]) assert.notEqual(state, WAITS[who]);
  assert.deepEqual([(await w.cards()).open, who === "the Assistant" ? await w.unsettled() : undefined], [[], undefined]);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual(w.told(), told);
});

test("Coding: held for a letter of the work its AI had a plugin do, it still goes on by itself once its wait is over: that round looks on and writes nothing, and the list has it wait for the person until they say", { timeout: 120_000 }, async t => {
  const w = await world(t, "Coding", [office()]), again = w.mail.call("desk.send", { text: "Again." }), finish: Step = request => finishSteps(request.messages as never)!;
  const { over } = await w.say("Have the letter sent, then wait for the plan.", { name: "change-capability", input: { capability_id: "office.begin", provider_id: OFFICE, input: { request_id: "one", title: "Letter", task: "Send the letter.", role: "clerk" } } },
    { name: "board-open", input: { id: "plan", title: "Read the plan", onFailure: "block-for-human" } }, { name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "plan" } }], reason: "The plan is still to come." } }, "Waiting.");
  await w.until("the letter to leave", async () => { await w.allowAll(); return w.mail.sent.length > 0; });
  const first = await over(), from = w.requests.length;
  const { open: [card] } = await w.until("it to be asked about", async () => { const cards = await w.cards(); return cards.open.length > 0 && cards; });
  assert.equal(await w.listed(), "queued");
  const went = w.goesOn(first.ref, w.mail.call("desk.log", {}), again, { name: "write", input: { path: "note.md", text: "x" } }, finish, finish, "It is not known yet.");
  await writeFile(join(w.f.directory, "plan"), "The plan.");
  const { frozen, phase, activity } = await went;
  assert.deepEqual([frozen.goes_on, phase, activity.map(({ name, state, error_code }) => [name, error_code ?? state])], ["wait", "completed", [["read-capability", "completed"], ["change-capability", "EFFECT_PAUSED_FOR_RECONCILE"], ["write", "EFFECT_PAUSED_FOR_RECONCILE"], ["board-read", "completed"], ["board-report", "completed"]]], "its own step it may still end");
  assert.deepEqual([w.requests.length > from, w.mail.sent.length], [true, 1]);
  // Coding has that round among its own by now, as it ended; what the list says of it waits for their word.
  await w.until("the list to say so", async () => await w.listed() === WAITS.Coding);
  assert.equal((await w.answer(card!.request.review_id, "not-happened")).status, 200);
  await w.until("the list to say that it is done", async () => await w.listed() === "done");
});

for (const [who, answer, restart] of [["Coding", "happened", true], ["Coding", "not-happened", false], ["the Assistant", "happened", false], ["the Assistant", "not-happened", true]] as const) {
  test(`${who}: a letter nobody knows was sent stops writing until the person says "${answer}"${restart ? ", also after a restart" : ""}`, { timeout: 120_000 }, async t => {
    const w = await world(t, who), send = (text: string) => w.mail.call("desk.send", { text });
    const first = await w.say("Send the letter.", send("The hall opens at nine."));
    await w.allow();
    const sent = (await first.over()).ref;
    assert.deepEqual(w.mail.sent, ["The hall opens at nine."]);
    assert.equal(await w.state(), WAITS[who]);
    assert.match(String(await w.until("the person to be told", () => w.told().length ? w.told() : undefined)), new RegExp(`^[^,]*${sent.run_id}[^,]*$`), "once, of that round");

    // The person is heard and looking goes on; no way of writing is open, and none of it asks them for anything.
    const frozen = async () => {
      const round = await w.say("What became of it?", w.mail.call("desk.log", {}), send("Again."), { name: "write", input: { path: "note.md", text: "x" } },
        { name: "delegate-work", input: { subagent: { idempotencyKey: randomUUID(), instruction: "Send it for me." } } },
        { name: "delegate-work", input: { title: "The letter", brief: "Send it for me.", acceptance: "It is sent." } }, "I looked.");
      const run = await round.over(), answers = w.answers(round.from);
      assert.equal(run.phase, "completed");
      assert.match(answers, /THE_LOG_OF_THE_DESK/);
      assert.equal(answers.match(/EFFECT_PAUSED_FOR_RECONCILE/g)?.length, 4, answers);
      assert.equal(w.mail.sent.length, 1);
      assert.equal(await w.state(), WAITS[who], "still waiting for the person's word once that round is over");
      const [end] = await w.until("its end to be told", () => { const told = w.toldOf().filter(({ key }) => key.includes(run.ref.run_id)); return told.length ? told : undefined; });
      if (who === "the Assistant") assert.equal(end.words, "workbench.assistant-notice.completed", "that round is done, whatever the one before it left");
    };
    await frozen();
    if (restart) { await w.f.restart(); await frozen(); }

    const { open: [card, ...more], html } = await w.cards();
    if (who === "the Assistant") {
      const [asked, ...others] = (await w.unsettled())!;
      assert.equal(others.length, 0);
      assert.match(asked!.html, /The hall opens at nine/, "its own page asks which letter it was about");
      for (const said of ["happened", "not-happened"]) assert.match(asked!.html, new RegExp(`data-write-said="${said}"`));
    }
    assert.ok(card && !more.length, "one card asks about the one letter");
    for (const said of ["happened", "not-happened"]) assert.match(html, new RegExp(`data-review-said="${said}"`));
    const told = w.told(), settled = await w.answer(card.request.review_id, answer);
    assert.equal(settled.status, 200, JSON.stringify(settled.body));
    assert.equal(settled.body.view!.receipt.effect_settled, answer === "happened");
    assert.equal(settled.body.view!.receipt.reconciliation?.actor_id, LOCAL_PERSON_ACTOR_ID);
    assert.equal((await w.answer(card.request.review_id, answer === "happened" ? "not-happened" : "happened")).status, 409, "said once");
    assert.notEqual(await w.state(), WAITS[who]);
    assert.equal(await w.phase(sent), "failed", "the round itself asks for nothing more");
    // One answer, on whichever card: the step under its round says it from then on, wherever that round is read.
    const said = async () => (await ensureSystemAgentService(w.f.host, w.f.home).agentHost.adapter("prologue").read(sent)).activity.flatMap(step => step.settled ? [step.settled.outcome] : []);
    assert.deepEqual(await said(), [answer === "happened" ? "completed" : "failed"]);
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.deepEqual(w.told().filter(key => !told.includes(key)), [], "nor is what they said news to them");
    if (who === "the Assistant") {
      assert.equal(await w.unsettled(), undefined);
      const round = await w.round(sent.run_id);
      assert.equal(round.activity.find(step => step.state === "unknown")?.settled, answer === "happened" ? "completed" : "failed", "the step under its round says what they said");
      assert.equal(round.stop_reason, readWorkbenchText("workbench.assistant-stop.outcome-checked", "zh"));
    }
    if (restart) {
      await w.f.restart();
      const kept = (await w.cards()).all.find(row => row.request.review_id === card.request.review_id)!;
      assert.deepEqual([kept.receipt.effect_settled, kept.receipt.reconciliation?.actor_id], [answer === "happened", LOCAL_PERSON_ACTOR_ID]);
      assert.deepEqual(await said(), [answer === "happened" ? "completed" : "failed"]);
    }

    // Writing is open again, asked about like any other, and the next round knows what the person said.
    const next = await w.say("Go on.", send("A second letter."), "Sent.");
    await w.allow();
    assert.equal((await next.over()).phase, "completed");
    assert.deepEqual(w.mail.sent, ["The hall opens at nine.", "A second letter."]);
    assert.match(JSON.stringify(w.requests[next.from]!.messages).replaceAll("\\", ""), new RegExp(`"input":"[^\\]]*The hall opens at nine[^\\]]*"happened":${answer === "happened"}`), "the model is told which it was");
  });
}

// The part is another plugin's conversation, so its card stands there: the Assistant hears of the answer without a card of its own.
test("a letter of a part Coding does is said to be unknown on the Assistant's board until the person says, and both read the same after", { timeout: 120_000 }, async t => {
  const mail = mailDesk(), coding = builtinPluginUuid("coding"), brief = "Send the letter.";
  const steps = { assistant: [{ name: "delegate-work", input: { title: "The letter", brief, acceptance: "It is sent.", role: `plugin:${coding}/builder` } }] as Said[], coding: [mail.call("desk.send", { text: "The hall opens at nine." })] as Said[] };
  const f = await codingProductHost(t, request => {
    const names = request.tools?.map(tool => tool.name) ?? [];
    if (!names.includes("read-round-text")) return cogniaModelResponse("{}");
    const next = steps[names.some(name => name.startsWith("coding_")) ? "coding" : "assistant"].shift() ?? "I handed it over.";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, pluginFixtures: { project: [mail.definition] } });
  const project = f.project.project_id, queue = ensureSystemAgentService(f.host, f.home).agentHost.reviews;
  const { work: { work_id } } = (await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text: "Have the letter sent.", request_id: randomUUID() })).body;
  const read = async (id: string) => (await f.call<AssistantWorkView & { next_html?: string }>(project, `/api/assistant/works/${id}`, undefined, "zh")).body;
  // Handing it to another plugin, then the letter itself.
  for (let given = 0; given < 2; given++) {
    const card = await t.waitFor(() => { const [one] = queue.list(project, "pending"); assert.ok(one); return one; }, { timeout: 30_000 });
    await queue.respond({ review_id: card.review_id, version: card.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
  }
  const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue"), frames: string[] = [], session = { runtime_id: "prologue", session_id: (await read(work_id)).work.session_id! };
  t.after(adapter.conversationBoard!.observe(session, view => { if (view.tasks[0]) frames.push(view.tasks[0].state); }, () => frames.push("unreadable")));
  await t.waitFor(() => assert.equal(frames.at(-1), "checking"), { timeout: 30_000 });
  assert.ok(!frames.includes("failed"), "nobody knows that it did not come off");
  const part = (await read(work_id)).delegated![0]!.work_id, runtime = (await read(part)).work.executor;
  const step = async () => (await read(part)).rounds.at(-1)!.activity.find(item => item.state === "unknown")!;
  assert.equal((await step()).settled, undefined);
  assert.equal((await read(part)).rounds[0]!.written_by, "host", "the brief is the AI's, not the person's");
  const held = (await f.call<{ reviews: Row[] }>(project, `/api/agent/reviews?run_session_id=${encodeURIComponent((runtime as { runtime_session_id: string }).runtime_session_id)}`)).body.reviews.filter(row => row.receipt.effect_uncertain);
  assert.equal(held.length, 1);
  // What waits for the person on the line above the input: the Assistant's part and Coding's own conversation.
  const waits = async () => (await f.call<{ tasks: { tasks: { waiting: boolean; source: { capability_id: string } }[] } }>(project, "/api/attention")).body.tasks.tasks.flatMap(task => task.waiting ? [task.source.capability_id] : []).sort();
  assert.deepEqual(await waits(), ["assistant.background.tasks", "coding.background.tasks"]);
  let heard = 0;
  t.after(onAttentionChangeOf(changed => { if (changed === null || changed === project) heard++; }));
  assert.equal((await f.call(project, "/api/agent/reviews/recovery", { review_id: held[0]!.request.review_id, action: "happened" })).status, 200);
  assert.deepEqual(await waits(), [], "it goes with the answer, not once each has looked again");
  assert.ok(heard > 0, "and the pages that say so are told");
  await t.waitFor(() => assert.equal(frames.at(-1), "held"), { timeout: 10_000 });
  assert.equal((await step()).settled, "completed");
  assert.doesNotMatch((await read(part)).next_html ?? "", /data-ix-step-id="(?:check|retry)"/, "nothing to look for, and nothing to do twice");
  assert.equal(mail.sent.length, 1);
});

for (const restart of [false, true]) test(`a helper's letter nobody knows was sent stops the whole conversation, which asks about it${restart ? ", also after a restart" : ""}`, { timeout: 120_000 }, async t => {
  const w = await world(t, "Coding"), send = (text: string) => w.mail.call("desk.send", { text });
  const helped = await w.say("Have the letter sent.", { name: "delegate-work", input: { subagent: { idempotencyKey: "letter", instruction: "SEND_IT: the letter." } } },
    send("From the helper."), send("From the conversation."), "The helper does not know.");
  await w.allow();
  assert.equal((await helped.over()).phase, "completed", "the conversation's own round goes on and ends");
  assert.deepEqual(w.mail.sent, ["From the helper."]);
  assert.match(w.answers(helped.from), /EFFECT_PAUSED_FOR_RECONCILE/);
  if (restart) await w.f.restart();
  assert.equal(await w.state(), WAITS.Coding);
  const looked = await w.say("Anything new?", w.mail.call("desk.log", {}), "Nothing.");
  assert.equal((await looked.over()).phase, "completed");
  const { open: [card, ...more] } = await w.cards();
  assert.ok(card && !more.length, "the card is with the conversation, not only with its helper");
  assert.equal((await w.answer(card.request.review_id, "happened")).status, 200);
  assert.notEqual(await w.state(), WAITS.Coding);
  const next = await w.say("Go on.", send("From the conversation."), "Sent.");
  await w.allow();
  await next.over();
  assert.deepEqual(w.mail.sent, ["From the helper.", "From the conversation."]);
});

/** The Host dies while the letter is on its way: its answer never comes, and nothing it writes from then on is kept. */
async function dies(t: TestContext, w: Awaited<ReturnType<typeof world>>, begin: () => Promise<unknown>) {
  const image = join(await mkdtemp(join(tmpdir(), "cut-off-")), "home"), held = Promise.withResolvers<object>();
  t.after(() => rm(dirname(image), { recursive: true, force: true }));
  w.mail.gate.held = held.promise;
  await begin();
  await w.allow();
  await w.until("the letter to leave", () => w.mail.sent.length === 1);
  await new Promise(resolve => setTimeout(resolve, 500));
  await cp(w.f.home, image, { recursive: true });
  held.reject(new Error("cut off")); await w.f.close();
  await rm(w.f.home, { recursive: true }); await cp(image, w.f.home, { recursive: true });
  await w.f.restart();
}

for (const who of ["Coding", "the Assistant"] as const) for (const by of ["it", "a helper of its"] as const) test(`${who}: the Host dies while a letter ${by} sends is on its way; the person ends that round before they know, and is asked about the letter all the same`, { timeout: 120_000 }, async t => {
  const w = await world(t, who), send = (text: string) => w.mail.call("desk.send", { text }), letter = send("The hall opens at nine.");
  await dies(t, w, () => w.say("Send the letter.", ...by === "it" ? [letter] : [{ name: "delegate-work", input: { subagent: { idempotencyKey: "letter", instruction: "SEND_IT: the letter." } } }, letter]));
  // The round has no end of its own. The person closes it without knowing yet: the letter stays unknown, is still asked about, and holds every write.
  assert.equal(await w.state(), WAITS[who]);
  const cut = await w.recovery();
  assert.ok(cut.length && cut.every(({ can_close }) => can_close), JSON.stringify(cut));
  if (by === "it") assert.deepEqual(cut.map(({ operations, blockers }) => [operations.map(({ outcome }) => outcome), blockers.length]), [[["unknown"], 1]]);
  for (const round of cut.sort((a, b) => Number(!a.subagent) - Number(!b.subagent))) await w.close(round);
  assert.deepEqual(await w.recovery(), []);
  assert.equal(await w.state(), WAITS[who]);
  const looked = await w.say("What became of it?", w.mail.call("desk.log", {}), send("Once more."), "Nobody knows yet.");
  assert.equal((await looked.over()).phase, "completed");
  assert.match(w.answers(looked.from), /EFFECT_PAUSED_FOR_RECONCILE/);
  const { open: [card, ...more] } = await w.cards();
  assert.ok(card && !more.length);
  assert.equal((await w.answer(card.request.review_id, "happened")).status, 200);
  assert.notEqual(await w.state(), WAITS[who]);
  const next = await w.say("And now?", w.mail.call("desk.log", {}), "It was sent.");
  assert.equal((await next.over()).phase, "completed");
  assert.deepEqual(w.mail.sent, ["The hall opens at nine."]);
});

for (const tool of ["keep-note", "remember"]) test(`a write nobody was asked about beforehand gets its card once nobody knows what became of it (${tool})`, async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), owner = { project_id: "p", plugin_id: "writer", install_id: "one" };
  const effect = { ref: { kind: "effect", id: "e-1", revision: 1 }, state: "reconcile-required", preparedAtMs: 1, proposal: { kind: "local_write", summary: "keep-note with text", inputFingerprint: "f",
    subject: { what: "tool", name: tool, input: '{"text":"WHAT_IT_WROTE"}' }, origin: { session: "helper", run: "r-1", toolCall: "c-1" } } };
  const indexes: Record<string, { ref: { id: string }; owner: typeof owner; attempts: object[]; parent_run?: object; settled_writes?: object }> = {
    root: { ref: { id: "root" }, owner, attempts: [] }, helper: { ref: { id: "helper" }, owner, attempts: [], parent_run: { session_id: "root", run_id: "r-0" } } };
  const proofs: string[] = [];
  restoreReviewHistory({ state: createRoundState(), options: { reviewQueue: queue }, index: { read: async (id: string) => indexes[id], peek: (id: string) => indexes[id], update: async (id: string, change: (index: object) => void) => change(indexes[id]!) },
    runtime: { effects: { readRecovery: async () => ({ effects: [], unavailable: [] }), openEffects: () => effect.state === "reconcile-required" ? [effect] : [], get: () => effect, inspectDispatch: async () => ({ state: effect.state === "completed" ? "dispatched" : "unknown", ok: true }),
      async reconcile(_ref: object, proof: { kind: string }) { proofs.push(proof.kind); effect.state = "completed"; return effect; } } } } as never, {} as never);
  await queue.refresh("p"); await queue.refresh("p");
  const [card, ...more] = queue.list("p");
  assert.ok(card && !more.length);
  assert.match(JSON.stringify(card.document), /WHAT_IT_WROTE/, "what it was to write can be read");
  // What the platform records itself is named as the person knows it, with the words it was to keep, never as a tool with its arguments.
  if (tool === "remember") assert.deepEqual(card.document, { kind: "tool-operation", tool, summary_text: [{ owner: "workbench", key: "workbench.kit.tool-title.remember" }], action_text: [{ owner: "workbench", key: "workbench.kit.tool-title.remember" }], fields: [{ key: "content", label_text: [reviewText("workbench.assistant-review.field.content")], value: "WHAT_IT_WROTE" }] });
  assert.equal(queue.receipt(card.review_id)!.holds_session, "root");
  const never = async () => { throw new Error("nothing to observe"); }, control = { beforeEffect() {}, assertCurrent() {} };
  const [first, second] = await Promise.allSettled(["happened", "not-happened"].map(action => queue.recover({ review_id: card.review_id, action: action as "happened", actor_id: "me" }, never, control)));
  assert.deepEqual([first!.status, second!.status], ["fulfilled", "rejected"], "two presses at once are one answer");
  assert.deepEqual(proofs, ["person-confirmed-happened"]);
  assert.equal(queue.receipt(card.review_id)!.holds_session, undefined);
  assert.equal((indexes.root!.settled_writes as Record<string, { actor_id: string }>)["e-1"]!.actor_id, "me", "kept with the conversation the write held back");
});

test("a write that was over before the restart is put on the record, and nobody is told of it as if it had just happened", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), owner = { project_id: "p", plugin_id: "writer", install_id: "one" }, told: string[] = [];
  const write = (id: string, state: string) => ({ ref: { kind: "effect", id, revision: 1 }, state, preparedAtMs: 1, pending: { ref: { id }, origin: { session: "s", run: "r" } },
    proposal: { kind: "local_write", summary: id, inputFingerprint: "f", subject: { what: "tool", name: "write", input: "{}" }, origin: { session: "s", run: "r", toolCall: id } } });
  const effects = [write("before", "completed"), write("broke", "failed"), write("still-out", "running")], of = ({ id }: { id: string }) => effects.find(({ ref }) => ref.id === id)!;
  const reference = (id: string) => ({ owner: { kind: "agent-review", ...owner }, id, version: "1" }), document = { kind: "text-edit", target_path: "a.ts", exists: true, before_text: "a", after_text: "b" };
  const index = { ref: { id: "s" }, owner, attempts: [{ run_id: "r" }] };
  queue.observeSettlement(({ review_id }) => { told.push(review_id); });
  restoreReviewHistory({ state: createRoundState(), options: { reviewQueue: queue }, index: { read: async () => index, peek: () => index },
    decisions: { read: async ({ id }: { id: string }) => ({ request: { review_id: id, reference: reference(id), run: { session_id: "s", run_id: "r" }, project_id: "p", plugin_id: owner.plugin_id, kind: document.kind, document, requested_at: "2026-12-29T00:00:00Z" }, record: { reference: reference(id), decision: "approve", actor_id: "me", decided_at: "2026-12-29T00:00:00Z", note: null, source: { kind: "direct" } } }) },
    runtime: { effects: { readRecovery: async () => ({ effects, unavailable: [] }), openEffects: () => [], get: of, inspectDispatch: async () => ({ state: "dispatched", ok: true }) } } } as never,
  { read: async ({ id }: { id: string }) => ({ ref: { id } }), reference: async ({ ref }: { ref: { id: string } }) => reference(ref.id), document: async () => document } as never);
  await queue.refresh("p");
  assert.deepEqual([queue.receipt("before")!.effect_settled, queue.receipt("broke")!.effect_settled, told], [true, false, []]);
  of({ id: "still-out" }).state = "completed";
  await queue.refresh("p");
  assert.deepEqual([queue.receipt("still-out")!.effect_settled, told], [true, ["still-out"]], "what ends now is told");
});

test("what the person said of a write is told to the next round only where it is what became of it: the write's own outcome may have come first", () => {
  const effect = (id: string, state: string) => [id, { state, proposal: { summary: id, subject: { what: "tool", name: "send-letter", input: `{"to":"${id}"}` } } }] as const;
  const effects = new Map([effect("arrived", "completed"), effect("agreed", "failed"), effect("open", "reconcile-required")]), said = (at: string) => ({ happened: false, actor_id: "me", at });
  const told = saidSinceLastRound({ effects: { get: ({ id }: { id: string }) => effects.get(id) } } as never, { attempts: [{ run_id: "r-1", started_at: "2026-12-26T01:00:00.000Z" }],
    settled_writes: { arrived: said("2026-12-26T02:00:00.000Z"), agreed: said("2026-12-26T02:00:01.000Z"), open: said("2026-12-26T02:00:02.000Z") } } as never);
  assert.deepEqual(told, [{ tool: "send-letter", input: '{"to":"agreed"}', happened: false, said_at: "2026-12-26T02:00:01.000Z" }]);
});

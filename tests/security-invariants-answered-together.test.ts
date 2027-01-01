import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { assistantServiceFor, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentReviewLaterAnswer } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID, type AssistantPendingReview } from "@molis-ai/molis-work-contracts/services/assistant";
import { WebSessions } from "@molis-ai/molis-work-host-base";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { ReviewDecisionStore } from "../horizontal/agent-host/dist/review-decisions.js";
import { LaterSteps } from "../horizontal/agent-host/dist/adapters/prologue-later-steps.js";
import { PrologueApprovalBridge, type ProloguePending, type ProloguePendingPort } from "../horizontal/agent-host/dist/adapters/prologue-approvals.js";
import { assistantGateway, until, write } from "./fixtures/assistant-gateway.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { personalPartition } from "./fixtures/assistant-partition.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// Decision 143 ③: the same thing done to several is one card, answered once. The runtime makes changes one after another, so the card of the first
// lists the later steps of that reply, and what the person said to each is given to it when its turn comes.
installHostUiText();

const NOTES = "51356ef3-5972-4da7-acd6-9636384c01ff";
const note = (input: unknown, capability_id = write.capability_id) => ({ name: "change-capability", input: { capability_id, provider_id: NOTES, input } });

/** A round whose one reply asks for `calls`, standing at its first card. */
async function asked(t: TestContext, calls: ReturnType<typeof note>[]) {
  const f = await assistantGateway(t, [() => reply(calls), () => reply()]);
  t.after(() => f.close());
  const { work } = await f.service.send({ text: "记几条笔记", request_id: randomUUID() }, { project_ref: f.project });
  const read = () => f.service.read(work.work_id);
  const card = (but?: string) => until(async () => (await read()).reviews.find(({ review_id }) => review_id !== but), "a card");
  const answer = (review: AssistantPendingReview, decision: "approve" | "reject", later?: AgentReviewLaterAnswer[], remember?: "permanent", boundary?: Parameters<typeof f.service.outcomes.decide>[2]) =>
    f.service.outcomes.decide(work.work_id, { review_id: review.review_id, version: review.version, decision, ...(remember ? { remember } : {}), ...(later ? { later } : {}) }, boundary);
  const over = async () => { await until(async () => (await read()).work.state === "completed", "the end of the round"); return read(); };
  const saved = () => (f.notes.prepare("SELECT body FROM notes").all() as { body: string }[]).map(({ body }) => body);
  return { f, work, read, card, answer, over, saved };
}
const each = (review: AssistantPendingReview, ...said: ("approve" | "reject")[]) => review.later!.map(({ step_id, version }, index) => ({ step_id, version, decision: said[index]! }));

test("S-answered-together one card lists what the reply does alike further on, one answer covers each of them as the person said, and nothing is asked again", async t => {
  const w = await asked(t, [note({ text: "一" }), note({ text: "二" }), note({ text: "三" })]);
  const first = await w.card();
  assert.deepEqual(first.later!.map(({ fields }) => fields.some(({ value }) => value === "二") ? "二" : fields.some(({ value }) => value === "三") ? "三" : fields), ["二", "三"], "each as its own card would have it");
  assert.equal((await w.read()).reviews.length, 1);
  const waited: string[] = [], stop = w.f.queue.observeWaiting(({ review_id }, waiting) => { if (waiting) waited.push(review_id); });
  await w.answer(first, "approve", each(first, "reject", "approve"));
  const done = await w.over();
  stop();
  assert.deepEqual(w.saved(), ["一", "三"]);
  assert.deepEqual(waited, [], "no later step waited for the person");
  assert.deepEqual(w.f.queue.list(w.f.project.project_id).map(({ review_id }) => { const { status, decided_by } = w.f.queue.receipt(review_id)!; return [status, decided_by]; }),
    [["approved", "web-user"], ["rejected", "web-user"], ["approved", "web-user"]], "each keeps the person's decision of its own");
  assert.equal(done.rounds.at(-1)!.phase, "completed");
});

test("S-answered-together a card answered without its list decides its own step, and the next is asked about in its turn; a list that is not the card's is refused", async t => {
  const w = await asked(t, [note({ text: "一" }), note({ text: "二" }), note({ text: "三" })]);
  const first = await w.card(), list = each(first, "approve", "approve");
  for (const wrong of [list.slice(1), [{ ...list[0]!, version: "0".repeat(64) }, list[1]!], [{ ...list[0]!, step_id: "call-other" }, list[1]!]]) {
    await assert.rejects(w.answer(first, "approve", wrong), { code: "agent.review_version_changed" });
  }
  assert.deepEqual([w.saved(), (await w.read()).reviews[0]!.review_id], [[], first.review_id], "it stays to be answered");
  await w.answer(first, "approve");
  const second = await w.card(first.review_id);
  assert.deepEqual([w.saved(), second.later!.length], [["一"], 1], "it lists what is left");
  await w.answer(second, "reject", each(second, "reject"));
  await w.over();
  assert.deepEqual(w.saved(), ["一"]);
});

test("S-answered-together only what is the same action and could be made as asked is listed; always allowing it said with the list goes for all of it", async t => {
  const w = await asked(t, [note({ text: "一" }), note({ text: 7 }), note({}, "fixture.notes.count"), note({ text: "二" })]);
  const first = await w.card();
  assert.deepEqual(first.later!.map(({ fields }) => fields.some(({ value }) => value === "二")), [true]);
  await w.answer(first, "approve", each(first, "approve"), "permanent");
  await w.over();
  assert.deepEqual(w.saved(), ["一", "二"]);
  assert.deepEqual(w.f.local.permissions.service.listGrantsSync({ capabilityPrefix: capability.actionOf(NOTES, write.capability_id) }).map(({ effect }) => effect), ["allow"]);
});

test("S-answered-together C-09 「不允许」 said after the card was answered stops the steps whose turn has not come, whatever the card said to them", async t => {
  const w = await asked(t, [note({ text: "一" }), note({ text: "二" })]);
  const first = await w.card(), { service } = w.f.local.permissions;
  // The first step is being made when the person changes their mind.
  let said: Promise<unknown> | undefined;
  w.f.seen.push = () => {
    said = service.setAnswer({ principal: { kind: "human", entry: "workbench" }, project_id: w.f.project.project_id },
      { scope: { kind: "home" }, subjectKey: "agents", capability: capability.actionOf(NOTES, write.capability_id), answer: "deny" });
    return 1;
  };
  await w.answer(first, "approve", each(first, "approve"));
  const done = await w.over();
  await said;
  assert.deepEqual(w.saved(), ["一"]);
  assert.deepEqual(done.reviews, [], "and nobody is asked about it");
});

test("S-answered-together P1-4: ongoing DecisionBoundary failing between step 1 and step 2 blocks step 2 auto-commit", async t => {
  const w = await asked(t, [note({ text: "一" }), note({ text: "二" })]);
  const first = await w.card();
  let boundaryValid = true;
  w.f.seen.push = () => { boundaryValid = false; return 1; };
  await w.answer(first, "approve", each(first, "approve"), undefined, {
    assertCurrent: () => { if (!boundaryValid) throw new Error("session ended"); },
  });
  const second = await w.card(first.review_id);
  assert.deepEqual(w.saved(), ["一"], "step 2 must not auto-commit once the boundary fails");
  await w.answer(second, "reject");
  const done = await w.over();
  assert.deepEqual(w.saved(), ["一"]);
  assert.equal(done.rounds.at(-1)!.phase, "completed");
});

// The steps have their turn after the page's request was answered: over real HTTP, with a real Web session, by each way a page answers a card.
for (const way of ["the conversation", "the list of what waits"] as const) test(`S-answered-together from ${way}, what was answered still stands once its request was answered, and ends with the person's session`, { timeout: 60_000 }, async t => {
  let now = 0;
  const sessions = new WebSessions("answered-together", () => now, 60_000), f = await serveHomeRuntime(t, {}, { webSessions: sessions });
  t.after(() => sessions.close());
  const agents = ensureSystemAgentService(f.host, f.home);
  t.mock.getter(agents, "ready", () => Promise.resolve());
  const { store } = assistantServiceFor({ localHost: f.host, homeDirectory: f.home, projectReference: testProjectReference(f.host, f.home), agentHost: agents.agentHost, agentReady: () => agents.ready, projectTitle: async () => null });
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "一起改三处", scope: personalPartition.project_id, project_ref: personalPartition, origin: null }), run = { session_id: "session", run_id: "run" };
  store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { session_id: run.session_id });
  const queue = agents.agentHost.reviews as AgentReviewQueue, document = { kind: "tool-operation" as const, tool: "notes.write", summary_text: [{ literal: "记一条" }], fields: [] };
  queue.bindDecisionStore(reviewDecisionStorage().store);
  const request = queue.request({ reference: { owner: { kind: "agent-review", project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: ASSISTANT_PLUGIN_ID, install_id: "install" }, id: "first", version: "v1" }, review_id: "first",
    project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: ASSISTANT_PLUGIN_ID, run, kind: "tool-operation", document, later: [{ step_id: "second", version: "v2", document }], requested_at: new Date().toISOString() });
  let kept: ReturnType<AgentReviewQueue["decisionBoundary"]>;
  queue.registerDecisionHandler("first", async (_input, commit) => { kept = queue.decisionBoundary("first"); return commit(); });
  const page = await fetch(f.origin), proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(await page.text())![1]!;
  const said = { version: "v1", decision: "approve", later: [{ step_id: "second", version: "v2", decision: "approve" }] };
  const [path, body] = way === "the conversation" ? [`/api/assistant/works/${work.work_id}/reviews/first`, said] : ["/api/agent/reviews/decide", { ...said, review_id: "first" }];
  const response = await f.request(path, { method: "POST", authorized: false, body,
    headers: { cookie: page.headers.getSetCookie().map(value => value.split(";")[0]).join("; "), "x-molis-work-page-session": proof } });
  // The request is over, whatever it says: this Home runs no round, so the conversation route has none to draw once the answer is recorded.
  await response.text();
  assert.deepEqual([queue.receipt("first")?.status, queue.receipt("first")?.decided_by], ["approved", LOCAL_PERSON_ACTOR_ID]);
  const stands = () => kept!.assertCurrent!(request);
  stands();
  if (way === "the conversation") {
    store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { archived: true });
    assert.throws(stands, { code: "assistant.scope" });
    store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { archived: false });
    stands();
  }
  now = 60_001;
  assert.throws(stands, { code: "actions.forbidden" }, "nothing is done on the answer of a session that is over");
});

test("S-answered-together P1-4: failed or unapproved first step rolls back kept later answers and LaterSteps.drop clears on round end", async () => {
  const later = new LaterSteps();
  later.observe("run-1", { type: "tool-call", call: { id: "step-1", name: "change-capability", input: {} } } as never);
  later.observe("run-1", { type: "tool-call", call: { id: "step-2", name: "change-capability", input: {} } } as never);
  later.keep("run-1", [{ step_id: "step-2", version: "v2", decision: "approve" }], "web-user");
  later.drop("run-1");
  assert.equal(later.take("run-1", "step-2"), undefined, "drop(runId) clears kept answers on round end/dispose");

  for (const mode of ["unapproved", "throws"] as const) {
    const steps = new LaterSteps();
    steps.observe("run-x", { type: "tool-call", call: { id: "step-1", name: "change-capability", input: {} } } as never);
    steps.observe("run-x", { type: "tool-call", call: { id: "step-2", name: "change-capability", input: {} } } as never);
    const saved = new Map<string, unknown>();
    const decisions = new ReviewDecisionStore({
      read: async id => saved.get(id),
      create: async (id, value, control) => { await control.beforeEffect(); control.assertCurrent(); saved.set(id, value); },
      withControl: async (control, work) => { await control.beforeEffect(); control.assertCurrent(); const out = await work(); control.assertCurrent(); return out; },
    });
    const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions });
    const pending: ProloguePending = {
      ref: { kind: "pending", id: `p-${mode}`, revision: 1 }, kind: "effect-approval", state: "open", why: "test",
      origin: { session: "sess-x", run: "run-x" }, preparedAtMs: Date.now(),
    };
    const doc = (summary: string) => ({ kind: "tool-operation" as const, tool: "notes.write", summary, summary_text: [{ literal: summary }], fields: [] });
    const port: ProloguePendingPort = {
      read: async () => pending,
      document: async () => doc("Write note"),
      reference: async () => ({ id: `prologue:${pending.ref.id}`, version: "v1", owner: { kind: "agent-review", plugin_id: "p", install_id: "i", project_id: "proj" } }),
      approvalAuthority: async () => ({ assertCurrent: () => {}, beforeEffect: async () => {} }),
      canAnswer: () => true,
      keepAnswers: (p, answers, actor, boundary) => { if (p.origin?.run) steps.keep(p.origin.run, answers, actor, boundary); },
      dropAnswers: (p, answers) => { if (p.origin?.run) steps.drop(p.origin.run, answers?.map(a => a.step_id)); },
      answer: async (_ref, _ans, assertBeforeAnswer) => {
        assertBeforeAnswer();
        if (mode === "throws") throw new Error("answer failed");
        return { authorized: false };
      },
    };
    const bridge = new PrologueApprovalBridge({ queue, pendings: port });
    const req = bridge.mirror({
      pending, owner: { project_id: "proj", plugin_id: "p" }, run: { session_id: "sess-x", run_id: "run-x" },
      kind: "tool-operation", document: doc("Write note"),
      reference: { id: `prologue:${pending.ref.id}`, version: "v1", owner: { kind: "agent-review", plugin_id: "p", install_id: "i", project_id: "proj" } },
      approval: { assertCurrent: () => {}, beforeEffect: async () => {} },
      later: [{ step_id: "step-2", version: "v2", document: doc("Write note 2") }],
    });
    await queue.respond({ review_id: req.review_id, version: "v1", decision: "approve", actor_id: "web-user", later: [{ step_id: "step-2", version: "v2", decision: "approve" }] });
    assert.equal(steps.take("run-x", "step-2"), undefined, `step 2 must be rolled back when first step ${mode}`);
    await bridge.close();
    queue.close();
  }
});

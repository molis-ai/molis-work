import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { QUESTION_CARD_TYPES } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions, type ObservationFactInput } from "@molis-ai/molis-work-contracts/services/observation";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { withToolAttempt } from "@molis-ai/molis-work-service-observation";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { assistantGateway, count, until, write } from "./fixtures/assistant-gateway.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { observationHome, person, pluginCaller } from "./fixtures/observation-home.js";

// 63-1 (specs/post-anticorruption-roadmap/reference/batches/63.md): one piece of work, followed from the tool attempt through the action it called to
// the receipt its owner gave. A real runtime, the real action gateway and a real store; only the model's replies are scripted.

installHostUiText();
const project = "project";

test("63-1: two tool attempts and one delivery read as two attempts and one delivery, each attempt joined to its own action", { timeout: 60_000 }, async t => {
  const observed = observationHome(t, [project]);
  const a = randomUUID(), b = randomUUID(), owner = randomUUID();
  const read: ActionDefinition = { ...count, capability_id: "notes.read", action: { ...count.action, scheduling: "concurrent" } };
  const publish: ActionDefinition = { ...write, capability_id: "report.publish" };
  const readBoth = () => reply([a, b, a].map(provider_id => ({ name: "read-capability", input: { provider_id, capability_id: "notes.read", input: {} } })));
  const publishOnce = () => reply({ name: "change-capability", input: { provider_id: owner, capability_id: "report.publish", input: { text: "Weekly report" } } });
  const f = await assistantGateway(t, [readBoth, publishOnce, publishOnce, () => reply()], {
    observeRun: ({ owner: session, call_id }) => observed.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: session.actor_id, project_id: session.project_id,
      install_id: session.install_id, ...(call_id ? { call_id } : {}) }),
    toolAttempt: withToolAttempt, actionObserved: (caller, action, value) => observed.layer.observed(caller, action, value),
  });
  t.after(() => f.close());
  for (const provider_id of [a, b]) f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id, title: "Notes" }, definitions: [read],
    handlers: [{ ...read, handle: () => ({ answer: "same words" }) }] });
  let published = 0;
  const late: Promise<unknown>[] = [];
  f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id: owner, title: "Reports" }, definitions: [publish], handlers: [{ ...publish, async handle() {
    if (++published === 1) throw new ActionError("actions.conflict", "The draft changed: private words", { text_key: "" });
    const delivered = { fact: `${owner}.delivery`, stage: "completed", outcome: "succeeded", work: { work_ref: "weekly-report" }, subjects: [{ kind: "report", id: "r1", version: 3 }] } as const;
    await observed.report(pluginCaller(owner, project), delivered);
    // The same receipt arrives again once the call is long over: it is the same delivery, and no longer part of that attempt.
    late.push(new Promise(resolve => setTimeout(resolve, 400)).then(() => observed.report(pluginCaller(owner, project), delivered)));
    return { saved: true };
  } }] });

  const sent = await f.service.send({ text: "Read both notebooks and publish the report.", request_id: randomUUID() }, { project_ref: f.project });
  assert.equal(sent.outcome, "started");
  const run_id = sent.run_id!, session_id = f.store.get(LOCAL_PERSON_ACTOR_ID, sent.work.work_id).session_id!;
  const approved = new Set<string>();
  await until(async () => {
    for (const review of f.queue.list(project, "pending")) if (!approved.has(review.review_id)) {
      approved.add(review.review_id);
      await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    }
    const view = await f.adapter.read({ run_id, session_id });
    if (["failed", "cancelled", "stopped"].includes(view.phase)) assert.fail(view.stop_reason ?? view.phase);
    return view.phase === "completed";
  }, "the round to end");
  await Promise.all(late);

  const records = await observed.records({ run_id });
  const attempts = records.filter(record => record.fact === "agent.tool"), calls = records.filter(record => record.fact === "action.call");
  assert.deepEqual(attempts.map(record => [record.stage, record.outcome]), [["read-capability", "succeeded"], ["read-capability", "succeeded"], ["read-capability", "succeeded"],
    ["change-capability", "failed"], ["change-capability", "succeeded"]]);
  assert.equal(new Set(attempts.map(record => record.detail.tool_call_id)).size, 5);
  const callOf = (attempt: (typeof attempts)[number]) => calls.filter(call => call.detail.tool_call_id === attempt.detail.tool_call_id);
  // Three reads of one capability at the same moment: each attempt finds its own, though two of them asked the same provider the same thing.
  assert.deepEqual(attempts.slice(0, 3).map(attempt => callOf(attempt).map(call => call.provider_id)), [[a], [b], [a]]);
  assert.ok(calls.every(call => call.work.invocation_id && !call.coalesced), "an attempt's read keeps a row of its own to be checked by");
  const digests = calls.filter(call => call.detail.action === "notes.read").map(call => JSON.stringify(call.evidence));
  assert.equal(new Set(digests).size, 1, "and the same content behind the rows is stored once");
  assert.deepEqual(attempts.slice(3).map(attempt => callOf(attempt).map(call => [call.outcome, call.detail.failure_class])), [[["failed", "conflict"]], [["succeeded", undefined]]]);
  // A call that failed keeps its code and sort on both sides of the link, and neither what it was asked nor what it said (S-18); one that succeeded is
  // kept by the action's record.
  const kept = async (record: { readonly record_id: string }) => (await observed.service.invoke(person({ project_id: project }), observationActions.evidenceGet, { record_id: record.record_id })).items
    .map(item => [item.role, item.status === "available" ? item.text : item.status === "missing" ? item.reason : item.status]);
  for (const record of [attempts[3]!, ...callOf(attempts[3]!), attempts[4]!]) assert.deepEqual(await kept(record), [["input", "by_rule"], ["result", "by_rule"]]);
  assert.deepEqual((await kept(callOf(attempts[4]!)[0]!))[0], ["input", JSON.stringify({ text: "Weekly report" })]);
  // The owner's receipt names the attempt it was given in; the one that came later names none, and is not guessed into one.
  const receipts = await observed.records({ work_ref: "weekly-report" });
  assert.deepEqual(receipts.map(record => [record.work.run_id, record.detail.tool_call_id]), [[run_id, attempts[4]!.detail.tool_call_id], [undefined, undefined]]);
  // One attempt, whole: what was tried, what it called and what came of it.
  assert.deepEqual((await observed.records({ run_id, tool_call_id: String(attempts[4]!.detail.tool_call_id) })).map(record => record.fact).sort(), ["action.call", "agent.tool", `${owner}.delivery`].sort());

  const { totals, gaps } = await observed.summary({ project_id: project });
  assert.deepEqual(totals.tools, { attempts: 5, outcomes: { succeeded: 4, failed: 1 }, linked: 5, no_action: 0, runtime: 0, unlinked: 0, ambiguous: 0 });
  assert.deepEqual([totals.actions.commands, totals.actions.commands_succeeded, totals.actions.from_tools], [2, 1, 5]);
  assert.deepEqual([totals.work.completed, totals.work.executed], [1, 1], "a receipt that arrives twice is one delivery");
  assert.deepEqual([totals.model.requests, totals.model.outcomes, totals.model.kinds.first, totals.model.model_unknown], [4, { succeeded: 4 }, 4, 0]);
  assert.deepEqual([totals.model.tokens.output, totals.model.tokens.cache_read], [{ known: 40, reported: 4, estimated: 0, unknown: 0 }, { known: 0, reported: 0, estimated: 0, unknown: 4 }], "cache the model never reported is unknown, not zero");
  assert.deepEqual(gaps, []);
  // The count is of the same rows a query returns.
  assert.equal(totals.records.rows, (await observed.records({ project_id: project })).length);
});

test("63-1 C-08: a write that was sent stays the attempt's when the tool returns first; one that was never sent is no action, not a tool of the runtime's", { timeout: 120_000 }, async t => {
  // Rejected at its review; out of time while its owner still works; cancelled by the person while its owner still works.
  for (const way of ["rejected", "slow", "cancelled"] as const) {
    const observed = observationHome(t, [project]), owner = randomUUID();
    const publish: ActionDefinition = { ...write, capability_id: "report.publish", action: { ...write.action, ...(way === "slow" ? { execution: { timeout_ms: 100 } } : {}) } };
    const f = await assistantGateway(t, [() => reply({ name: "change-capability", input: { provider_id: owner, capability_id: "report.publish", input: { text: "Weekly report" } } }), () => reply()], {
      observeRun: ({ owner: session }) => observed.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: session.actor_id, project_id: session.project_id }),
      toolAttempt: withToolAttempt, actionObserved: (caller, action, value) => observed.layer.observed(caller, action, value),
    });
    try {
      let entered = false, finish = () => {};
      const working = new Promise<void>(resolve => { finish = resolve; });
      f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id: owner, title: "Reports" }, definitions: [publish],
        handlers: [{ ...publish, async handle() { entered = true; await working; return { saved: true }; } }] });
      const sent = await f.service.send({ text: "Publish the report.", request_id: randomUUID() }, { project_ref: f.project });
      const run_id = sent.run_id!, session_id = f.store.get(LOCAL_PERSON_ACTOR_ID, sent.work.work_id).session_id!;
      const review = await until(() => f.queue.list(project, "pending")[0], "the write's review");
      await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: way === "rejected" ? "reject" : "approve" });
      if (way !== "rejected") await until(() => entered, "the owner at work");
      const stopped = way === "cancelled" ? f.adapter.control({ run_id, session_id }, { kind: "cancel" }) : undefined;
      // The tool has answered; the owner, where it was asked, is still at work.
      await until(async () => (await observed.records({ fact: "agent.tool" })).length, `the ${way} tool's return`);
      if (way === "cancelled") {
        // Until the owner's answer arrives the attempt is a gap to be checked, not a call that was never made.
        const { tools: open } = (await observed.summary()).totals;
        assert.deepEqual([open.unlinked, open.no_action], [1, 0]);
      }
      finish();
      await stopped;
      const calls = () => observed.records({ fact: "action.call" });
      if (way !== "rejected") await until(async () => (await calls()).length, "the action's record");
      const [attempt] = await observed.records({ fact: "agent.tool" }), { tools, actions } = (await observed.summary()).totals;
      assert.deepEqual((await calls()).map(call => [call.work.run_id, call.detail.tool_call_id]), way === "rejected" ? [] : [[run_id, attempt!.detail.tool_call_id]], way);
      assert.deepEqual([tools.attempts, tools.linked, tools.no_action, tools.runtime, actions.from_tools], way === "rejected" ? [1, 0, 1, 0, 0] : [1, 1, 0, 0, 1], way);
      assert.deepEqual([attempt!.detail.provider_id, attempt!.detail.capability_id], [owner, "report.publish"], "what was asked for, whether or not it was allowed");
    } finally { await f.close(); }
  }
});

test("63-1 OCL-15: with recording paused, or a recorder that fails, the round runs, the write lands and nothing is counted", { timeout: 60_000 }, async t => {
  for (const broken of [false, true]) {
    const observed = observationHome(t, [project]);
    if (!broken) await observed.service.invoke(person({ project_id: project }), observationActions.settingsSet, { paused: true });
    const fail = () => { throw new Error("recorder fault"); };
    const f = await assistantGateway(t, [() => reply({ name: "change-capability", input: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", capability_id: write.capability_id, input: { text: "Kept" } } }), () => reply()], {
      observeRun: ({ owner }) => broken ? { record: fail } : observed.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: owner.actor_id, project_id: owner.project_id }),
      toolAttempt: withToolAttempt, actionObserved: broken ? fail : (caller, action, value) => observed.layer.observed(caller, action, value),
    });
    try {
      const sent = await f.service.send({ text: "Keep one note.", request_id: randomUUID() }, { project_ref: f.project });
      const run_id = sent.run_id!, session_id = f.store.get(LOCAL_PERSON_ACTOR_ID, sent.work.work_id).session_id!;
      const review = await until(() => f.queue.list(project, "pending")[0], "the write's review");
      await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
      await until(async () => (await f.adapter.read({ run_id, session_id })).phase === "completed", "the round to end");
      assert.deepEqual(f.seen, [{ text: "Kept" }], "done once");
    } finally { await f.close(); }
    assert.equal((await observed.summary()).totals.records.rows, 0);
  }
});

test("63-1: a round cut short is closed in the records too, once the person closed it", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-cut-round-")), facts: ObservationFactInput[] = [];
  const modelEndpoint = await loopbackModel(t, async () => reply({ name: "ask-user", input: { why: "Which day?", questions: [{ id: "day", type: "text", prompt: "Day" }] } }));
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.cut-round-test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"),
    questionTypes: QUESTION_CARD_TYPES, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }), observeRun: () => ({ record: fact => { facts.push(fact); } }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  let adapter = await make();
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const owner = { project_id: project, plugin_id: randomUUID(), install_id: "test", actor_id: LOCAL_PERSON_ACTOR_ID };
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Cut" });
  const asked = await adapter.start({ ...owner, session, role_id: "helper", role: { role_id: "helper", execution: "operate", prompts: [], host_tools: ["ask-user"] }, task: "Book a day" });
  await until(async () => (await adapter.read(asked.ref)).awaiting_input.some(item => item.answerable), "the question");
  await adapter.close(); adapter = await make();
  const ends = () => facts.filter(fact => fact.fact === "agent.run" && fact.work?.run_id === asked.ref.run_id).map(fact => [fact.stage, fact.outcome, fact.detail?.code]);
  assert.deepEqual(ends(), [["started", "succeeded", undefined]], "nobody saw it end");
  const { runs } = await adapter.recovery!.inspect(session);
  await adapter.recovery!.close(session, asked.ref.run_id, runs.find(run => run.run_id === asked.ref.run_id)!.version);
  assert.deepEqual(ends(), [["started", "succeeded", undefined], ["recovered", "succeeded", undefined], ["ended", "failed", "RUN_INTERRUPTED"]]);
});

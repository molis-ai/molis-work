import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONNECTOR_MCP_PROVIDER_PREFIX } from "@molis-ai/molis-work-contracts/services/connector-host";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { observationActions, type ObservationFactInput, type ObservationModelBilling } from "@molis-ai/molis-work-contracts/services/observation";
import { withObservationSource, withToolAttempt, type ExitAction, type ExitObservation } from "@molis-ai/molis-work-service-observation";
import { hostTextGeneration, type HostTextOptions, observeHostTextUsage, hostTextOrigin } from "@molis-ai/molis-work-service-models";
import { hostWorkTitler } from "@molis-ai/molis-work-app-local-host/testing";
import { liveObservation, setLiveObservation } from "../apps/local-host/dist/observation-live.js";
import { managedTeamReceipt } from "../apps/local-host/dist/team-ai.js";
import { materialPrompt, promptRequest } from "../apps/local-host/dist/agent-definitions/instructions.js";
import { ASSISTANT_WORK_TITLE } from "../apps/local-host/dist/agent-definitions/system-prompts.js";
import { flushPendingOfferedSkills, recordSkillStage } from "../apps/local-host/dist/agent-definitions/skill-catalog-host.js";
import { openTestHome } from "./fixtures/test-home.js";
import { observationHome, person, pluginCaller } from "./fixtures/observation-home.js";

// 63-1: `observation.records.summarize` is the one place work records are counted (specs/observation-collection/design.md §11.2). Each case takes
// something that would be easy to count wrong, and checks the count against the rows a query returns.

const A = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", B = "738c293f-f4f6-4752-9526-2580d65c2ae4";
const agentOrigin = (project_id = "p1", call_id = "op-1") => ({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id, call_id }) as const;
const save: ExitAction = { capability_id: "notes.save", provider_id: A, operation: "command" }, list: ExitAction = { capability_id: "notes.list", provider_id: A, operation: "query" };
const done = (extra: Partial<ExitObservation> = {}): ExitObservation => ({ invocation_id: randomUUID(), started_at: Date.parse("2026-12-01T08:00:00Z"), ended_at: Date.parse("2026-12-01T08:00:01Z"),
  handler_started: true, input: { text: "x" }, result: { saved: true }, outcome: { ok: true }, aborted: false, ...extra });
const agent = (extra: Partial<ActionCallContext> = {}): ActionCallContext => person({ audience: "agent", actor_id: "agent:prologue", call_id: "op-1", ...extra });
/** As a round records its attempts: a directly bound action by name, a gateway tool only as one that calls, a tool of the runtime's own as neither. */
const tool = (run_id: string, tool_call_id: string, outcome: "succeeded" | "failed" = "succeeded", kind: "bound" | "gateway" | "runtime" = "bound"): ObservationFactInput => ({ fact: "agent.tool", outcome, stage: kind, work: { run_id },
  detail: { tool_call_id, ...(kind === "bound" ? { provider_id: A, capability_id: "notes.save" } : kind === "gateway" ? { calls_action: true } : {}) } });

test("63-1: an attempt with no link of its own is said to have none, never given the nearest action", async t => {
  const home = observationHome(t), agentRecords = home.layer.sink("agent").bind(agentOrigin());
  const call = (attempt: { run_id: string; tool_call_id: string } | undefined, action = save, extra = {}) => {
    const run = async () => home.layer.observed(agent(), action, done(extra));
    return attempt ? withToolAttempt(attempt, run) : run();
  };
  // One attempt that called two actions, one refused before it called any, one that succeeded while its action is on record without the link.
  await call({ run_id: "run-1", tool_call_id: "t1" }); await call({ run_id: "run-1", tool_call_id: "t1" }, list);
  agentRecords.record(tool("run-1", "t1"));
  agentRecords.record(tool("run-1", "t2", "failed")); agentRecords.record(tool("run-1", "g2", "failed", "gateway"));
  await call(undefined); agentRecords.record(tool("run-1", "t3")); agentRecords.record(tool("run-1", "g3", "succeeded", "gateway"));
  // Sent, and nobody knows with what result: not "nothing was called". Reading the records themselves is kept nowhere by rule, so it is no gap.
  agentRecords.record({ ...tool("run-1", "g4", "failed", "gateway"), detail: { tool_call_id: "g4", calls_action: true, failure_class: "outcome_unknown" } });
  agentRecords.record({ ...tool("run-1", "g5", "succeeded", "gateway"), detail: { tool_call_id: "g5", calls_action: true, provider_id: "system.observation", capability_id: "observation.records.query" } });
  // The model gave two calls of one round the same number: which of them saved is not known.
  await call({ run_id: "run-1", tool_call_id: "same" }); agentRecords.record(tool("run-1", "same", "failed")); agentRecords.record(tool("run-1", "same"));
  // The same number in another round is another attempt, and a tool of the runtime's own calls no action.
  await call({ run_id: "run-2", tool_call_id: "t1" }); agentRecords.record(tool("run-2", "t1"));
  agentRecords.record(tool("run-2", "t9", "succeeded", "runtime"));
  const { totals } = await home.summary();
  assert.deepEqual(totals.tools, { attempts: 11, outcomes: { succeeded: 7, failed: 4 }, linked: 2, no_action: 2, runtime: 2, unlinked: 3, ambiguous: 2 });
  assert.equal(totals.tools.attempts, (await home.records({ fact: "agent.tool" })).length);
  assert.deepEqual([totals.actions.calls, totals.actions.from_tools], [5, 4]);
});

test("63-1: an action the attempt had begun is still its own when it ends later; what the scope left behind begins without its name", async t => {
  const home = observationHome(t);
  let late: Promise<void> | undefined, slow: Promise<void> | undefined;
  await withToolAttempt({ run_id: "run-1", tool_call_id: "t1" }, async () => {
    // A model call the action made has a run of its own; its tokens belong to the round that asked for it.
    home.layer.sink("agent").bind(agent()).record({ fact: "agent.usage", stage: "inference", outcome: "succeeded", work: { run_id: "own-run" }, detail: { call_id: "c1" } });
    // Cancelled or out of time, the tool returns first and the write it sent settles afterwards.
    const started_at = Date.now();
    slow = new Promise<void>(resolve => setTimeout(resolve, 30)).then(() => home.layer.observed(agent(), save, done({ invocation_id: "slow", started_at })));
    late = new Promise<void>(resolve => setTimeout(resolve, 60)).then(() => home.layer.observed(agent(), save, done({ invocation_id: "late", started_at: Date.now() })));
    await new Promise(resolve => setTimeout(resolve, 5));
  });
  await Promise.all([slow, late]);
  const records = await home.records(), usage = records.find(record => record.fact === "agent.usage");
  const [held, after] = ["slow", "late"].map(id => records.find(record => record.work.invocation_id === id));
  assert.deepEqual([held!.work.run_id, held!.detail.tool_call_id], ["run-1", "t1"], "sent before the attempt ended, so it can be found from it");
  assert.deepEqual([usage!.work.run_id, usage!.detail.parent_run_id, usage!.detail.tool_call_id], ["own-run", "run-1", "t1"]);
  assert.deepEqual([after!.work.run_id, after!.detail.tool_call_id], [undefined, undefined], "a job the attempt started is not the attempt");
});

test("63-1: a plugin's or the shell's word links nothing, refers to nothing it did not say and proves only its own work", async t => {
  const home = observationHome(t);
  await home.report(pluginCaller(A), { fact: `${A}.saved`, outcome: "succeeded", detail: { tool_call_id: "t1", parent_run_id: "run-1", confirmed_by_owner: B, evaluation_replay_id: "r1", size: 3 } });
  assert.deepEqual((await home.records())[0]!.detail, { size: 3 }, "links, delivery references and replays are the layer's own fields");
  // Reported while an attempt of one round runs, it is that round's, whatever round it says it belongs to.
  await withToolAttempt({ run_id: "run-1", tool_call_id: "t1" }, () => home.report(pluginCaller(A), { fact: `${A}.moved`, outcome: "succeeded", work: { run_id: "run-2" } }));
  assert.deepEqual((await home.records({ fact: `${A}.moved` })).map(record => [record.work.run_id, record.detail]), [["run-1", { tool_call_id: "t1" }]]);
  await home.report(person(), { fact: "ui.outcome", stage: "completed", outcome: "succeeded", work: { work_ref: "w" } }, { fact: "ui.outcome", stage: "adopted", outcome: "succeeded", work: { work_ref: "w" } },
    { fact: "ui.outcome", stage: "chosen", outcome: "succeeded", work: { work_ref: "w" } });
  home.layer.sink("scheduler").bind({ kind: "background", entry: "schedule", actor_id: "system", project_id: "p1" }).record({ fact: "scheduler.run", stage: "completed", outcome: "succeeded", work: { work_ref: "w" } });
  const { totals } = await home.summary();
  assert.deepEqual([totals.work.completed, totals.work.adopted, totals.work.selected], [0, 0, 1], "a click is a click; a service that owns no receipt of the kind counts nowhere");
});

test("63-1: a delivery is its owner's, once: repeats, references, undoing and the same number elsewhere", async t => {
  const home = observationHome(t);
  const delivered = (plugin: string, work_ref: string, more: Partial<ObservationFactInput> = {}): ObservationFactInput => ({ fact: `${plugin}.delivery`, stage: "completed", outcome: "succeeded", work: { work_ref }, ...more });
  // Two attempts at one piece of work, then its receipt twice.
  await home.report(pluginCaller(A), delivered(A, "report", { stage: "executed", outcome: "failed" }), delivered(A, "report"), delivered(A, "report"));
  // The same number from another owner, another installation and another project is other work.
  await home.report(pluginCaller(B), delivered(B, "report"));
  await home.report(pluginCaller(A, "p1", "second-install"), delivered(A, "report"));
  await home.report(pluginCaller(A, "p2"), delivered(A, "report"));
  // B passed work on to A: A's receipt is the delivery. A second reference names one nobody confirmed.
  await home.report(pluginCaller(B), delivered(B, "job-1", { work: { work_ref: "job-1", confirmed_by: { owner: A, work_ref: "report" } } }),
    delivered(B, "job-2", { work: { work_ref: "job-2", confirmed_by: { owner: A, work_ref: "never" } } }));
  const one = (await home.summary()).totals.work, all = (await home.summary({ all_projects: true })).totals.work;
  assert.deepEqual([one.executed, one.completed, one.referenced, one.referenced_unconfirmed], [3, 3, 2, 1]);
  assert.deepEqual([all.completed, all.completed_then_undone], [4, 0]);
  assert.deepEqual((await home.records({ work_ref: "job-1" })).map(record => [record.work.confirmed_by, record.detail]), [[{ owner: A, work_ref: "report" }, {}]]);
  // Neither another project's delivery of that number nor a replay of the work confirms it or takes anything back.
  await home.report(pluginCaller(A, "p2"), delivered(A, "never"));
  await withObservationSource("replay", () => home.report(pluginCaller(A), delivered(A, "never"), { fact: `${A}.delivery`, stage: "undone", outcome: "succeeded", work: { work_ref: "report" } }), "replay-1");
  const untouched = (await home.summary({ all_projects: true })).totals.work;
  assert.deepEqual([untouched.referenced_unconfirmed, untouched.completed_then_undone, untouched.undone], [1, 0, 0]);
  const replayed = (await home.summary({ all_projects: true, include_simulated: true })).totals.work;
  assert.deepEqual([replayed.completed, replayed.completed_then_undone, replayed.undone], [6, 0, 1], "shown beside the real work, the replay still takes nothing back from it");
  // Taken back later: it was delivered, and then undone.
  home.at("2026-12-02T08:00:00.000Z");
  await home.report(pluginCaller(A), { fact: `${A}.delivery`, stage: "undone", outcome: "succeeded", work: { work_ref: "report" } });
  const after = (await home.summary({ until: "2026-12-01T23:00:00.000Z" })).totals.work;
  assert.deepEqual([after.completed, after.completed_then_undone, after.undone], [3, 1, 0], "the window the work was delivered in knows it was undone later");
});

test("OCL-10: equal answers in one operation keep each project's reads and separate system checks", async t => {
  const home = observationHome(t), call_id = randomUUID();
  const tasks = { capability_id: "assistant.background.tasks", provider_id: "system.assistant.rules", operation: "query" };
  // One Home attention request asks the same system provider in every open project. Empty lists are identical.
  const read = (project_id: string) => home.layer.observed(person({ project_id, call_id }), tasks, done({ input: {}, result: { tasks: [] } }));
  read("p1"); read("p2"); read("p1");
  await withObservationSource("system_check", async () => read("p2"));
  const rows = await home.records({ call_id, all_projects: true, include_simulated: true });
  assert.deepEqual(rows.map(row => [row.project_id, row.source_class, row.coalesced?.count ?? 1]), [
    ["p1", "real", 2], ["p2", "real", 1], ["p2", "system_check", 1],
  ]);
  for (const [project_id, count] of [["p1", 2], ["p2", 1]] as const) {
    const summary = await home.summary({ project_id, call_id });
    assert.deepEqual(summary.totals.records, { rows: 1, facts: count });
    assert.equal(summary.totals.actions.queries, count);
  }
  home.layer.clearProject("p1");
  assert.equal((await home.summary({ project_id: "p2", call_id })).totals.actions.queries, 1);
});

test("63-1: folded reads, paused recording and replays keep the count and the rows saying the same", async t => {
  const home = observationHome(t);
  for (let n = 0; n < 3; n++) home.layer.observed(agent(), list, done());
  const rows = await home.records({ fact: "action.call" });
  assert.deepEqual([rows.length, rows[0]!.coalesced?.count], [1, 3]);
  const folded = (await home.summary()).totals;
  assert.deepEqual([folded.records, folded.actions.calls, folded.actions.queries], [{ rows: 1, facts: 3 }, 3, 3]);
  // A replay of the same work is on record and is nobody's work unless asked for.
  await withObservationSource("replay", async () => { home.layer.observed(agent(), save, done()); await home.report(pluginCaller(A), { fact: `${A}.delivery`, stage: "completed", outcome: "succeeded", work: { work_ref: "w" } }); }, "replay-1");
  assert.deepEqual([(await home.summary()).totals.actions.commands, (await home.summary({ use: "lookback" })).totals.work.completed], [0, 0]);
  assert.deepEqual([(await home.summary({ replay_id: "replay-1", include_simulated: true })).totals.actions.commands, (await home.summary({ source_classes: ["replay"] })).totals.work.completed], [1, 1]);
  // While recording is paused nothing is counted, and the summary says so instead of showing little work.
  await home.service.invoke(person(), observationActions.settingsSet, { paused: true });
  home.layer.observed(agent(), save, done());
  assert.equal((await home.summary()).recording.state, "paused");
  home.at("2026-12-01T09:00:00.000Z");
  await home.service.invoke(person(), observationActions.settingsSet, { paused: false });
  const resumed = await home.summary();
  assert.equal(resumed.totals.actions.commands, 0);
  assert.ok(resumed.gaps.some(gap => gap.reason === "recording_paused"), JSON.stringify(resumed.gaps));
});

test("63-1: one request is one request whether it was seen sent, has its receipt or both, and a model nobody named stays unnamed", async t => {
  const home = observationHome(t), records = home.layer.sink("agent").bind(agentOrigin()), work = { run_id: "run-1" };
  const model = (model_id: string) => ({ conditions: { model: { provider: "anthropic-compatible", model_id } } });
  const sent = (model_call_id: string, more: Partial<ObservationFactInput> = {}): ObservationFactInput => ({ fact: "agent.model_request", stage: "response-observed", outcome: "succeeded", work, ...model("m1"),
    ...more, detail: { model_call_id, duration_ms: 100, ttft_ms: 10, ...more.detail } });
  const receipt = (model_call_id: string, more: Partial<ObservationFactInput> = {}): ObservationFactInput => ({ fact: "agent.usage", stage: "model", outcome: "succeeded", work,
    ...more, detail: { model_call_id, input_tokens: 10, output_tokens: 1, cache_read_tokens: 4, cache_write_tokens: 2, prompt_includes_cache: false, cost: 0.5, currency: "USD", ...more.detail } });
  records.record(sent("c1")); records.record(receipt("c1", { ...model("m1"), detail: { attempt_kind: "first" } })); records.record(receipt("c1", { ...model("m1"), stage: "compaction" }));
  records.record(sent("c2", { outcome: "unknown", stage: "dispatched-or-unknown" }));
  records.record(sent("c3", { outcome: "no_action", stage: "not-dispatched" }));
  records.record(receipt("c4", { detail: { prompt_includes_cache: true } }));
  const { totals, groups } = await home.summary({ group_by: "model" });
  assert.deepEqual([totals.model.requests, totals.model.outcomes, totals.model.not_sent, totals.model.model_unknown], [3, { succeeded: 2, unknown: 1 }, 1, 1]);
  assert.deepEqual(totals.model.tokens.prompt, { known: 26, reported: 2, estimated: 0, unknown: 1 }, "16 with the cache beside the input, 10 with it inside");
  assert.deepEqual(totals.model.cost, { by_currency: [{ currency: "USD", amount: 1, requests: 2, estimated: 0, estimated_amount: 0 }], unknown: 1, local: 0 });
  assert.deepEqual([totals.model.duration_ms, totals.model.ttft_ms.known], [{ known: 200, reported: 2, estimated: 0, unknown: 1 }, 20]);
  assert.deepEqual(groups.map(group => [group.key, group.model.requests]), [["anthropic-compatible/m1", 2]], "the fourth request's tokens are in the totals and under nobody's name");
});

test("63-1: each way of grouping adds up to the same records", async t => {
  const home = observationHome(t), records = home.layer.sink("agent").bind(agentOrigin());
  const started = (run_id: string, role_id: string, prompts: string[]) => records.record({ fact: "agent.run", stage: "started", outcome: "succeeded", work: { run_id }, detail: { role_id }, conditions: { prompts: prompts.map(key => ({ key, hash: "h" })) } });
  const skill = (run_id: string, stage: string, ...ids: string[]) => records.record({ fact: "agent.skill", stage, outcome: "succeeded", work: { run_id }, subjects: ids.map(id => ({ kind: "skill", id })) });
  started("run-1", "writer", ["base", "writer"]); started("run-2", "reader", ["base"]);
  skill("run-1", "offered", "x", "y", "z"); skill("run-1", "selected", "x", "y"); skill("run-1", "effective", "x"); skill("run-1", "effective", "x"); skill("run-1", "rejected_over_limit", "y"); skill("run-2", "offered", "x");
  home.layer.observed(agent(), { ...save, plugin: { uuid: A } }, done()); home.layer.observed(agent(), { ...save, provider_id: B, plugin: { uuid: A } }, done({ outcome: { ok: false, code: "actions.timeout" } }));
  // Half past eleven at night in Shanghai and half past midnight there are one UTC day, and two of the person's days.
  home.at("2026-12-02T15:30:00.000Z"); await home.report(pluginCaller(A), { fact: `${A}.late`, outcome: "succeeded" });
  home.at("2026-12-02T16:30:00.000Z"); await home.report(pluginCaller(A, "p2"), { fact: `${A}.later`, outcome: "succeeded" });

  const keys = async (group_by: "role" | "prompt" | "skill" | "action" | "plugin" | "provider" | "project" | "run") => (await home.summary({ group_by, all_projects: true })).groups;
  assert.deepEqual((await keys("role")).map(group => [group.key, group.records.rows]), [["writer", 6], ["reader", 2]]);
  assert.deepEqual((await keys("prompt")).map(group => [group.key, group.records.rows]), [["base", 8], ["writer", 6]]);
  assert.deepEqual((await keys("skill")).map(group => [group.key, group.skills]), [
    ["x", { offered: 2, selected: 1, rejected_over_limit: 0, effective: 1 }], ["y", { offered: 1, selected: 1, rejected_over_limit: 1, effective: 0 }], ["z", { offered: 1, selected: 0, rejected_over_limit: 0, effective: 0 }]]);
  assert.deepEqual((await keys("action")).map(group => [group.key, group.provider_id, group.actions.outcomes]), [["notes.save", A, { succeeded: 1 }], ["notes.save", B, { failed: 1 }]]);
  assert.deepEqual([(await keys("plugin")).map(group => [group.key, group.records.rows]), (await keys("provider")).map(group => group.key)], [[[A, 4]], [A, B]], "one plugin under two installations, and what it reported itself");
  assert.deepEqual((await keys("project")).map(group => [group.key, group.records.rows]), [["p1", 11], ["p2", 1]]);
  const days = (time_zone: string) => home.summary({ group_by: "day", time_zone, all_projects: true }).then(found => found.groups.map(group => [group.key, group.records.rows]));
  assert.deepEqual([await days("UTC"), await days("Asia/Shanghai")], [[["2026-12-02", 2], ["2026-12-01", 10]], [["2026-12-03", 1], ["2026-12-02", 1], ["2026-12-01", 10]]]);
  await assert.rejects(home.summary({ group_by: "day", time_zone: "Nowhere/City" }), { code: "observation.invalid_query" });
  // A caller's own sets: each on its own, and together nothing twice.
  const rows = await home.records(), [first, second, third] = rows.map(row => row.record_id);
  const sets = await home.summary({ group_by: "record_set", record_sets: [{ id: "one", record_ids: [first!, second!] }, { id: "two", record_ids: [second!, third!] }, { id: "gone", record_ids: ["missing"] }] });
  assert.deepEqual([sets.totals.records.rows, sets.groups.map(group => [group.key, group.records.rows])], [3, [["one", 2], ["two", 2]]]);
  for (const unclear of [{ record_sets: [{ id: "one", record_ids: [first!] }] }, { group_by: "record_set" as const }, { group_by: "record_set" as const, record_ids: [first!], record_sets: [] }]) {
    await assert.rejects(home.summary(unclear), { code: "observation.invalid_query" }, "sets that would be ignored, or that replace another choice, are refused");
  }
});

test("63-1 OCL-11: counting is reading: the same people, projects and purposes, and a purpose turned off stops it at once", async t => {
  const home = observationHome(t);
  await home.report(pluginCaller(A, "p1"), { fact: `${A}.saved`, outcome: "succeeded" }); await home.report(pluginCaller(A, "p2"), { fact: `${A}.saved`, outcome: "succeeded" });
  const forbidden = { code: "observation.forbidden" };
  for (const caller of [agent(), pluginCaller(A), person({ audience: "mcp", actor_id: "mcp:client", principal: { kind: "mcp_client", client_id: "client" } as never })]) {
    assert.equal((await home.summary({}, caller)).totals.records.rows, 1, "its own project");
    await assert.rejects(home.summary({ all_projects: true }, caller), forbidden);
    await assert.rejects(home.summary({ project_id: "p2" }, caller), forbidden);
    await assert.rejects(home.summary({ use: "lookback" }, caller), forbidden);
    // Naming another project's records does not reach them either.
    const [other] = await home.records({ project_id: "p2" });
    assert.equal((await home.summary({ record_ids: [other!.record_id] }, caller)).totals.records.rows, 0);
    assert.equal((await home.summary({ group_by: "record_set", record_sets: [{ id: "x", record_ids: [other!.record_id] }] }, caller)).totals.records.rows, 0);
  }
  await assert.rejects(home.summary({ project_id: "closed" }), forbidden);
  await home.service.invoke(person(), observationActions.settingsSet, { uses: { assistant: false, evaluation: false } });
  await assert.rejects(home.summary({}, agent()), { code: "observation.use_disabled" });
  await assert.rejects(home.summary({ use: "evaluation" }), { code: "observation.use_disabled" });
  assert.equal((await home.summary()).totals.records.rows, 1, "the person still looks back");
  assert.equal((await home.records({ fact: "action.call" })).length, 0, "counting is not itself work on record");
});

test("63-1: single-call AI (wired callers & hostTextGeneration auto-observation) and Team Managed AI appear in observation.records.summarize", async t => {
  const home = observationHome(t);
  const unmount = setLiveObservation(home.home, { layer: home.layer, sink: (name: Parameters<typeof home.layer.sink>[0]) => home.layer.sink(name) } as never);
  t.after(unmount);

  const knownUsage = {
    input: { source: "reported" as const, tokens: 12 }, output: { source: "reported" as const, tokens: 4 },
    cacheRead: { source: "unknown" as const, tokens: undefined }, cacheWrite: { source: "unknown" as const, tokens: undefined },
    cost: { source: "unknown" as const, amount: undefined, currency: undefined },
  };
  // Every single call goes through `hostTextGeneration`, which records it; no caller does.
  const env = { MOLIS_WORK_TEXT_API_KEY: "fixture-key", MOLIS_WORK_TEXT_BASE_URL: "https://model.example/v1", MOLIS_WORK_TEXT_API_FORMAT: "openai-chat-completions", MOLIS_WORK_TEXT_MODEL: "auto-obs-model" };
  const resolveInference: NonNullable<HostTextOptions["resolveInference"]> = async () => ({
    async completeTextResult(input) {
      const run_ref = { kind: "run" as const, id: "auto-obs-run", revision: 1 };
      const execution = {
        run_ref, state: "completed" as const, configuredModel: input.model, reportedModels: [],
        usage: [knownUsage],
        attempts: [{ run_ref, callId: "c-auto", sequence: 1, kind: "first" as const, protocol: input.protocol, model: input.model, outcome: "completed" as const, target: "primary" as const, usage: knownUsage }],
      };
      input.onReceipt?.(execution);
      return { ...execution, value: input.structured ? '{"title":"Quarterly review"}' : "ok", ...(input.structured ? { structured: { title: "Quarterly review" } } : {}) };
    },
    async completeText() { throw new Error("unexpected"); },
    async generateImages() { throw new Error("unexpected"); },
    async evaluateTypeSafe() { throw new Error("unexpected"); },
    async probeModel() { throw new Error("unexpected"); },
    async transcribe() { throw new Error("unexpected"); },
  });
  // 1. A caller that names whose work it is (hostWorkTitler): under that project, once.
  const titler = hostWorkTitler(home.home, () => hostTextGeneration({ homeDirectory: home.home, env: { ...env, MOLIS_WORK_TEXT_MODEL: "titler-model" }, resolveInference }));
  const drafted = await titler("Summarize Q4", { signal: new AbortController().signal, projectId: "p1" });
  assert.equal(drafted?.title, "Quarterly review");

  // 2. One that names nobody, outside every action: the Host's own work.
  const generate = hostTextGeneration({ homeDirectory: home.home, env, resolveInference })!;
  const prepared = materialPrompt(home.home, ASSISTANT_WORK_TITLE, fencedMaterials({ request: "raw text" }, "REQUEST_1"));
  assert.equal((await generate(prepared.user, promptRequest(prepared))).value, "ok");

  // 3. Team Managed AI populates a real attempts entry with unknown usage fields (never 0) so summarize counts it.
  const managed = managedTeamReceipt("team-req-1", "team-model-v1");
  assert.equal(managed.attempts.length, 1);
  assert.deepEqual([managed.attempts[0]!.outcome, managed.attempts[0]!.protocol, managed.attempts[0]!.model], ["completed", "team-managed", "team-model-v1"]);
  assert.deepEqual([managed.attempts[0]!.usage.input.source, managed.attempts[0]!.usage.input.tokens], ["unknown", undefined]);
  observeHostTextUsage(home.home, hostTextOrigin({ actor_id: "alice", project_id: null, call_id: "team-req-1" }), "team-ai.reply")?.(managed);

  const { totals, groups } = await home.summary({ all_projects: true, group_by: "model" });
  assert.equal(totals.model.requests, 3);
  assert.equal((await home.summary({ project_id: "p1", group_by: "model" })).totals.model.requests, 1, "the title counts for its project");
  const byKey = new Map(groups.map(group => [group.key, group]));
  assert.equal(byKey.get("openai-compatible/titler-model")?.model.requests, 1);
  assert.equal(byKey.get("openai-compatible/auto-obs-model")?.model.requests, 1);
  const teamGroup = byKey.get("team-managed/team-model-v1");
  assert.ok(teamGroup, "Team Managed AI appears under team-managed/<model> in summarize");
  assert.equal(teamGroup.model.requests, 1);
  assert.deepEqual(teamGroup.model.tokens.input, { known: 0, reported: 0, estimated: 0, unknown: 1 }, "unknown usage stays unknown, never 0");
  assert.deepEqual(teamGroup.model.tokens.output, { known: 0, reported: 0, estimated: 0, unknown: 1 });
  assert.deepEqual(teamGroup.model.cost, { by_currency: [], unknown: 1, local: 0 });
});

test("63-1: pre-start offered skills carry the round's run_id once started so run/role/prompt summaries count offered accurately", async t => {
  const home = observationHome(t);
  const unmount = setLiveObservation(home.home, { layer: home.layer, sink: (name: Parameters<typeof home.layer.sink>[0]) => home.layer.sink(name) } as never);
  t.after(unmount);

  const ref1 = { source: { kind: "plugin" as const, plugin_id: A }, skill_id: "outline", install_id: "inst-1" };
  const ref2 = { source: { kind: "plugin" as const, plugin_id: B }, skill_id: "review", install_id: "inst-2" };
  const preStartCaller = agent({ call_id: "call-pre-1", skill_round: { consumer: "assistant", named: [], round: "call-pre-1", assembled: [ref1, ref2] } });
  recordSkillStage(home.home, preStartCaller, "offered", [ref1, ref2]);
  assert.equal((await home.records({ fact: "agent.skill" })).length, 0, "pre-start offered waits until run_id exists");

  const recorder = home.layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p1", call_id: "call-pre-1" });
  const sessionSubjects = [{ kind: "agent_session", id: "session-1" }];
  recorder.record({
    fact: "agent.run", stage: "started", outcome: "succeeded", work: { run_id: "run-offered-1" }, subjects: sessionSubjects,
    detail: { role_id: "writer" }, conditions: { prompts: [{ key: "writer.base", hash: "h1" }] },
  });
  flushPendingOfferedSkills(home.home, "call-pre-1", "run-offered-1", recorder, sessionSubjects);

  const rows = await home.records({ fact: "agent.skill" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.work.run_id, "run-offered-1");
  assert.equal((await home.summary({ group_by: "run" })).groups.find(g => g.key === "run-offered-1")?.skills.offered, 2);
  assert.equal((await home.summary({ group_by: "role" })).groups.find(g => g.key === "writer")?.skills.offered, 2);
  assert.equal((await home.summary({ group_by: "prompt" })).groups.find(g => g.key === "writer.base")?.skills.offered, 2);
  assert.equal((await home.summary()).totals.skills.offered, 2);
});

test("75-A: usage statistics count only with the person's own yes, which no other use implies, and turning it off stops them at once", async t => {
  const home = observationHome(t);
  await home.report(pluginCaller(A), { fact: `${A}.saved`, outcome: "succeeded" });
  const off = { code: "observation.use_disabled" }, forbidden = { code: "observation.forbidden" };
  const uses = async () => (await home.service.invoke(person(), observationActions.settingsGet, {})).uses;
  assert.deepEqual([(await uses()).statistics, (await uses()).evaluation], [false, true], "off until the person says yes; evaluation being on says nothing of it");
  await assert.rejects(home.summary({ use: "statistics", all_projects: true }), off);
  await home.service.invoke(person(), observationActions.settingsSet, { uses: { statistics: true } });
  assert.equal((await home.summary({ use: "statistics", all_projects: true })).totals.records.rows, 1);
  // The person's own view: an Agent or a plugin asking for it is refused even while it is on.
  await assert.rejects(home.summary({ use: "statistics" }, agent()), forbidden);
  await assert.rejects(home.summary({ use: "statistics" }, pluginCaller(A)), forbidden);
  await home.service.invoke(person(), observationActions.settingsSet, { uses: { statistics: false } });
  await assert.rejects(home.summary({ use: "statistics", all_projects: true }), off, "what was counted before is not shown again");
  assert.equal((await uses()).statistics, false);
});

test("75-A: a summary bills each model at the person's own price: free on this machine, the cache's saving at its price, no price no amount", async t => {
  const billing = new Map<string, ObservationModelBilling>([
    ["anthropic-compatible/priced", { kind: "priced", price: { currency: "USD", input: 4, output: 16, cache_read: 0.5, cache_write: 5 } }],
    ["openai-compatible/local", { kind: "local" }],
    ["openai-compatible/unpriced", { kind: "unpriced" }],
  ]);
  let reads = 0;
  const home = observationHome(t, ["p1", "p2"], undefined, { modelBilling: () => { reads += 1; return target => billing.get(`${target.protocol}/${target.model}`) ?? { kind: "unknown" }; } });
  const receipts = home.layer.sink("agent").bind(agentOrigin());
  const receipt = (call_id: string, provider: string, model_id: string, detail: Record<string, number | string | boolean>) => receipts.record({ fact: "agent.usage", stage: "inference",
    outcome: "succeeded", work: { run_id: "run-1" }, conditions: { model: { provider, model_id } }, detail: { call_id, ...detail } });
  // At the person's price, the provider counting the cache beside the input: a million tokens read from it and a quarter million written.
  receipt("c1", "anthropic-compatible", "priced", { input_tokens: 100, output_tokens: 10, cache_read_tokens: 1_000_000, cache_write_tokens: 250_000, prompt_includes_cache: false, cost: 1.25, currency: "USD", cost_source: "estimated" });
  receipt("c2", "anthropic-compatible", "priced", { input_tokens: 50, output_tokens: 5, prompt_includes_cache: false, cost: 0.5, currency: "USD", cost_source: "estimated" });
  receipt("c3", "openai-compatible", "local", { input_tokens: 70, output_tokens: 7, cache_read_tokens: 20, prompt_includes_cache: true, cost_source: "unknown" });
  receipt("c4", "openai-compatible", "unpriced", { input_tokens: 80, output_tokens: 8, cache_read_tokens: 40, prompt_includes_cache: true, cost_source: "unknown" });
  receipt("c5", "openai-compatible", "gone", { input_tokens: 9, output_tokens: 1, cache_read_tokens: 3, prompt_includes_cache: true, cost_source: "unknown" });

  const { totals, groups } = await home.summary({ group_by: "model" });
  assert.equal(reads, 1, "the prices are read once for the whole summary");
  // Two estimates at the price; the model on this machine is free, so it is neither an amount nor unknown; the other two are unknown.
  assert.deepEqual(totals.model.cost, { by_currency: [{ currency: "USD", amount: 1.75, requests: 2, estimated: 2, estimated_amount: 1.75 }], unknown: 2, local: 1 });
  // 1,000,000 read at 4 − 0.5 saves 3.5; 250,000 written at 5 instead of 4 costs 0.25 more. Without a price the cache's saving is not known.
  assert.deepEqual(totals.model.cache_saving, { by_currency: [{ currency: "USD", amount: 3.25, requests: 1 }], unpriced: 2 });
  const by = new Map(groups.map(group => [group.key, group.model]));
  assert.deepEqual(by.get("anthropic-compatible/priced")!.cache_saving.by_currency, [{ currency: "USD", amount: 3.25, requests: 1 }]);
  assert.deepEqual([by.get("openai-compatible/local")!.cost.local, by.get("openai-compatible/local")!.cost.unknown, by.get("openai-compatible/local")!.cache_saving.unpriced], [1, 0, 0]);
  assert.deepEqual([by.get("openai-compatible/unpriced")!.cost.unknown, by.get("openai-compatible/unpriced")!.cache_saving.unpriced], [1, 1]);

  // Without the Host's prices nothing is free and nothing is saved: those numbers are unknown, never zero.
  const bare = observationHome(t);
  bare.layer.sink("agent").bind(agentOrigin()).record({ fact: "agent.usage", stage: "inference", outcome: "succeeded", work: { run_id: "run-1" },
    conditions: { model: { provider: "openai-compatible", model_id: "local" } }, detail: { call_id: "c1", input_tokens: 70, cache_read_tokens: 20, prompt_includes_cache: true } });
  const plain = (await bare.summary()).totals.model;
  assert.deepEqual([plain.cost.local, plain.cost.unknown, plain.cache_saving], [0, 1, { by_currency: [], unpriced: 1 }]);
});

test("75-A: only the retained real requests in live partitions, rechecking consent after the project lookup", async t => {
  const entered = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>();
  let waiting = false;
  const projects = ["personal", "p1", "p2"];
  const home = observationHome(t, projects, undefined, { readableProjects: async () => {
    if (waiting) { waiting = false; entered.resolve(); await unblock.promise; }
    return projects;
  } });
  for (const project_id of [...projects, null]) {
    const recorder = home.layer.sink("agent").bind({ ...agentOrigin(), project_id });
    const put = () => recorder.record({
      fact: "agent.usage", outcome: "succeeded", work: { run_id: "same" }, detail: { call_id: "same", input_tokens: 3 },
    });
    put();
    await withObservationSource("trial", put);
  }
  home.layer.flush();
  projects.pop();
  const scope = { use: "statistics", all_projects: true, since: "2026-12-01T00:00:00Z", until: "2026-12-01T23:59:59Z" } as const;
  await home.service.invoke(person(), observationActions.settingsSet, { uses: { statistics: true, evaluation: false } });
  await assert.rejects(home.summary({ ...scope, use: "evaluation" }), { code: "observation.use_disabled" });
  await assert.rejects(home.summary({ ...scope, project_id: "p2" }), { code: "observation.forbidden" });
  const rows = await home.records(scope);
  const summary = await home.summary({ ...scope, group_by: "project" });
  assert.equal((await home.summary({ ...scope, include_simulated: true })).totals.model.requests, 3);
  assert.deepEqual(await home.records({ ...scope, source_classes: ["trial"] }), []);
  assert.deepEqual((await home.service.invoke(person(), observationActions.settingsGet, {})).statistics_projects, ["p1", "personal"]);
  assert.equal(rows.length, 3);
  assert.deepEqual(summary.groups.map(g => g.key).sort(), ["", "p1", "personal"]);
  assert.equal(summary.totals.model.requests, rows.length);
  assert.equal(summary.totals.model.tokens.input.known, 9);
  assert.equal((await home.summary({ ...scope, project_id: "personal" })).totals.model.requests, 1);
  waiting = true;
  const reading = home.summary(scope);
  await entered.promise;
  await home.service.invoke(person(), observationActions.settingsSet, { uses: { statistics: false } });
  unblock.resolve();
  await assert.rejects(reading, { code: "observation.use_disabled" });
});

test("75-A: no project list is never permission to count every retained project", async t => {
  const home = observationHome(t, ["p1"], undefined, { readableProjects: async () => undefined });
  for (const project_id of ["p1", null]) home.layer.sink("agent").bind({ ...agentOrigin(), project_id }).record({
    fact: "agent.usage", outcome: "succeeded", work: { run_id: "r" }, detail: { call_id: "c1", input_tokens: 40 },
  });
  const view = await home.service.invoke(person(), observationActions.settingsSet, { uses: { statistics: true } });
  assert.deepEqual(view.statistics_projects, []);
  const all = { all_projects: true, use: "statistics" } as const;
  assert.equal((await home.records(all)).length, 1);
  assert.deepEqual((await home.summary({ ...all, group_by: "project" })).groups.map(row => row.key), [""]);
  await assert.rejects(home.summary({ use: "statistics", project_id: "p1" }), { code: "observation.forbidden" });
});

test("75-A: day, model and plugin reconcile across midnight and partial cache reports use matching denominators", async t => {
  const home = observationHome(t, ["p1"], "2026-12-01T23:59:59Z");
  const records = home.layer.sink("agent").bind({ ...agentOrigin(), install_id: A });
  const conditions = { model: { provider: "openai-compatible", model_id: "test" } };
  const work = { run_id: "r" };
  records.record({ fact: "agent.model_request", work, outcome: "succeeded", conditions, detail: { model_call_id: "1" } });
  home.at("2026-12-02T00:00:01Z");
  const put = (id: string, usage: Record<string, string | number | boolean>) => records.record({
    fact: "agent.usage", work, conditions, outcome: "succeeded", stage: "inference",
    detail: { call_id: id, prompt_id: "title", prompt_includes_cache: true, ...usage },
  });
  put("1", { input_tokens: 80, cache_read_tokens: 20, cost: 3, cost_source: "estimated", currency: "USD" });
  put("2", { input_tokens: 200, cost: 5, cost_source: "reported", currency: "USD" });
  put("3", { cache_read_tokens: 100, cost: 4, cost_source: "reported", currency: "CNY" });
  const day = await home.summary({ group_by: "day", time_zone: "UTC" });
  assert.deepEqual(day.groups.map(g => [g.key, g.model.requests]), [["2026-12-02", 2], ["2026-12-01", 1]]);
  const { model } = day.totals;
  assert.equal(model.inference, 3);
  assert.equal(model.requests_without_usage, 3, "one call lacks both counts and two lack only output");
  assert.deepEqual(model.cost.by_currency, [
    { currency: "CNY", amount: 4, estimated_amount: 0, estimated: 0, requests: 1 },
    { currency: "USD", amount: 8, estimated_amount: 3, estimated: 1, requests: 2 },
  ]);
  assert.deepEqual([model.tokens.prompt.known, model.tokens.cache_read.known, model.tokens.ordinary.known], [280, 120, 60]);
  assert.deepEqual([model.tokens.matched_prompt.known, model.tokens.matched_read.known, model.tokens.matched_read.unknown], [80, 20, 2]);
  assert.equal((await home.summary({ group_by: "prompt" })).groups[0]?.starts, 1);
  assert.deepEqual((await home.summary({ group_by: "plugin" })).groups.map(g => [g.key, g.model]), [[A, model]]);
  assert.deepEqual((await home.summary({ group_by: "model" })).groups[0]?.model, model);
  home.layer.observed(agent(), { ...save, provider_id: CONNECTOR_MCP_PROVIDER_PREFIX + "repository" }, done());
  home.layer.observed(agent(), save, done());
  assert.deepEqual((await home.summary({ group_by: "mcp" })).groups.map(g => [g.key, g.actions.calls]), [[CONNECTOR_MCP_PROVIDER_PREFIX + "repository", 1]]);
});

test("75-A: an estimated read affects only derived fields that use it, and a skill is counted in each partition", async t => {
  const home = observationHome(t);
  for (const project of ["p1", "p2"]) {
    const records = home.layer.sink("agent").bind(agentOrigin(project));
    const work = { run_id: "shared" };
    records.record({ fact: "agent.usage", outcome: "succeeded", work, stage: "model", detail: {
      model_call_id: "call", input_tokens: 60, cache_read_tokens: 10, cache_read_tokens_source: "estimated",
      cache_write_tokens: 0, prompt_includes_cache: project === "p1",
    } });
    records.record({ fact: "agent.skill", outcome: "succeeded", work, stage: "effective", subjects: [{ kind: "skill", id: "plan" }] });
  }
  const summary = await home.summary({ group_by: "project", all_projects: true });
  assert.equal(summary.totals.skills.effective, 2);
  const tokens = (id: string) => summary.groups.find(row => row.key === id)!.model.tokens;
  assert.deepEqual([tokens("p1").prompt.reported, tokens("p1").ordinary.estimated, tokens("p1").matched_read.estimated], [1, 1, 1]);
  assert.deepEqual([tokens("p2").prompt.estimated, tokens("p2").ordinary.reported, tokens("p2").matched_read.estimated], [1, 1, 1]);
});

test("75-A: the web panel cannot substitute a different use, replay or untimed read, or come from a plugin page", async t => {
  const home = await openTestHome(t);
  const post = (body: object, plugin = false) => fetch(home.origin + "/api/observation/summary", {
    method: "POST", headers: {
      origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken,
      "x-molis-work-idempotency-key": randomUUID(), ...(plugin ? { "x-molis-plugin-page": "1" } : {}),
    }, body: JSON.stringify(body),
  });
  const window = { use: "statistics", since: "2026-12-01T00:00:00Z", until: "2026-12-01T23:59:59Z", group_by: "model", all_projects: true };
  assert.equal((await post(window)).ok, false);
  await home.web.post("/api/observation/settings/set", { uses: { statistics: true, evaluation: false } });
  assert.equal((await post(window)).status, 200);
  assert.equal((await post(window, true)).status, 403);
  for (const bad of [{ use: "statistics" }, { ...window, use: "lookback" }, { ...window, include_simulated: true }, { ...window, source_classes: ["replay"] }]) {
    assert.equal((await post(bad)).status, 400);
  }
  await home.web.post("/api/observation/settings/set", { uses: { statistics: false } });
  assert.equal((await post(window)).ok, false);
});

test("P1-12 liveObservation matches the same Home across a symlinked path", async t => {
  const { mkdtempSync, rmSync, symlinkSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "molis-obs-symlink-"));
  const realHome = join(root, "real-home");
  const linkHome = join(root, "link-home");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(realHome);
  symlinkSync(realHome, linkHome, "dir");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const host = { marker: "live" } as never;
  const unmount = setLiveObservation(realHome, host);
  t.after(unmount);
  assert.equal(liveObservation(linkHome), host, "symlinked Home resolves to the same live observation entry");
  unmount();
  assert.equal(liveObservation(realHome), undefined);
  assert.equal(liveObservation(linkHome), undefined);
});

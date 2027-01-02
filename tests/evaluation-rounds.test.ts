import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, bindActionHandler, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  EVALUATION_SETS, evaluationActions, type EvaluationDeterministicRule, type EvaluationMade, type EvaluationRoundDetail, type EvaluationSampleDraft, type EvaluationRoundView, type EvaluationRunView, type EvaluationSampleInput, type EvaluationSampleListOutput,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import {
  EVALUATION_BANK, EvaluationBenchFailure, EvaluationService, collectTaskWork, type EvaluationBench, type EvaluationJudge,
} from "@molis-ai/molis-work-service-evaluation";
import { ObservationLayer, observationKeys, withToolAttempt, type ObservationEnvironment } from "@molis-ai/molis-work-service-observation";
import { packageManifest } from "./fixtures/code-package.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";

installHostUiText();

// 63-2a: rounds of questions the Assistant does in an environment of its own, scored on what that environment recorded. The environment here
// is a project of the test's Home that only the bench writes to: what a round makes of a room's records is under test, not the room itself.

const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [], ...extra,
});

/** A judge that reads a requirement as words the text must hold; what is made of its answer is under test. */
const literalJudge: EvaluationJudge = async ({ text, done, points }) => ({ prompt_hash: "literal", points: points.map(({ point_id, requirement, forbidden }) => {
  const held = [text, ...(done ?? []).map(step => step.input ?? "")].some(part => part.includes(requirement));
  return { point_id, verdict: held === !forbidden ? "met" : "not_met" };
}) });

/** `refused`: the actions tried by a tool call that was turned down before it reached their owner. `within`: the round was started by a tool call of this other round. */
/** `calls`: actions called in the round; `within` names the call whose handler made it. */
type Answering = (sample: EvaluationSampleInput, room: string, signal?: AbortSignal) => Promise<{ reply: string; sent?: boolean; lookup?: { provider_id: string; capability_id: string; denied: boolean }; left_open?: boolean; in_items?: readonly string[]; made?: EvaluationMade; creators?: NonNullable<EvaluationRunView["answer"]>["creators"]; package?: PluginPackageBundle; calls?: readonly { id: string; provider_id: string; capability_id: string; within?: string; result?: unknown }[]; kept?: NonNullable<EvaluationRunView["answer"]>["kept"]; refused?: readonly { readonly provider_id: string; readonly capability_id: string; readonly tool_call_id?: string }[]; within?: string }>;

function rig(t: TestContext, answering: Answering, judge: EvaluationJudge = literalJudge, more: Partial<EvaluationBench> = {}) {
  const home = mkdtempSync(join(tmpdir(), "evaluation-rounds-"));
  const projects = new Set<string>();
  const env: ObservationEnvironment = { platformVersion: "0.63.0", now: () => new Date(), projectClass: id => projects.has(id) ? "user" : undefined,
    readableProjects: async () => [...projects] };
  const secrets = new Map<string, string>();
  const layer = new ObservationLayer({ home, env, flushDelayMs: 5,
    keys: has => observationKeys({ get: key => secrets.get(key) ?? null, createIfAbsent: (key, value) => !secrets.has(key) && !!secrets.set(key, value) }, has) });
  const service = new ActionService(undefined, { observed: (caller, action, value) => layer.observed(caller, action, value), pluginPermits: permitsInOneSpace });
  const observationActions = layer.actions(() => undefined);
  service.registerProvider({ provider: { provider_id: "system.observation", title: "工作记录", kind: "system" }, definitions: observationActions.definitions, handlers: observationActions.handlers });
  let rooms = 0, modelDown = 0;
  const asked: string[] = [];
  const bench: EvaluationBench = {
    ...more,
    resolveModel: async choice => {
      if (choice?.provider_id === "gone") throw new ActionError("evaluation_host.model_required", "No such text model", { text_key: "common.error.model-required" });
      return { provider_id: choice?.provider_id ?? "fixture", model_id: choice?.model_id ?? "fixture-model", provider_name: "Fixture" };
    },
    do: async ({ sample, signal }) => {
      if (modelDown > 0) { modelDown--; throw new EvaluationBenchFailure("model_unavailable", "down"); }
      const room = `room-${++rooms}`;
      projects.add(room);
      asked.push(sample.sample_id);
      const { reply, sent, lookup, refused, within, kept, left_open, in_items, made, creators, package: bundle, calls } = await answering(sample, room, signal);
      const run_id = `run-${room}`, agent = layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: "agent:assistant", project_id: room });
      agent.record({ fact: "agent.run", outcome: "succeeded", stage: "started", work: { run_id } });
      if (lookup) await withToolAttempt({ run_id, tool_call_id: "lookup" }, () => layer.observed(
        { actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" }, project_id: room, permissions: [] },
        { capability_id: lookup.capability_id, provider_id: lookup.provider_id, operation: "query" },
        { invocation_id: `lookup-${room}`, started_at: Date.now(), ended_at: Date.now(), handler_started: true, input: {},
          result: lookup.denied ? undefined : {}, outcome: lookup.denied ? { ok: false, code: "forbidden" } : { ok: true }, aborted: false }));
      if (sent !== undefined) await withToolAttempt({ run_id, tool_call_id: "call-1" }, () => layer.observed({ actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" }, project_id: room, permissions: [] },
        { capability_id: "mail.send", provider_id: "fixture-mail", operation: "command" },
        { invocation_id: `inv-${room}`, started_at: Date.now(), ended_at: Date.now(), handler_started: true, input: { body: reply }, result: { sent }, outcome: sent ? { ok: true } : { ok: false, code: "network" }, aborted: false }));
      // The runtime records every tool call, one that reached the action's owner beside the owner's own record of it.
      const inRound = (record: () => void) => within === undefined ? record() : withToolAttempt({ run_id: within, tool_call_id: "call-outer" }, async () => record());
      if (sent !== undefined) await inRound(() => agent.record({ fact: "agent.tool", outcome: sent ? "succeeded" : "failed", stage: "change-capability", work: { run_id },
        detail: { tool_call_id: "call-1", calls_action: true, provider_id: "fixture-mail", capability_id: "mail.send", ...(sent ? {} : { failure_class: "unavailable" }) } }));
      for (const [index, asked] of (refused ?? []).entries()) agent.record({ fact: "agent.tool", outcome: "failed", stage: "change-capability", work: { run_id },
        detail: { tool_call_id: `refused-${index}`, calls_action: true, ...asked, failure_class: "forbidden" } });
      for (const { id, provider_id, capability_id, within: parent, result = {} } of calls ?? []) await withToolAttempt({ run_id, tool_call_id: id }, () => layer.observed(
        { actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" }, project_id: room, permissions: [] }, { capability_id, provider_id, operation: "command" },
        { invocation_id: `${id}-${room}`, ...(parent ? { parent_invocation_id: `${parent}-${room}` } : {}), started_at: Date.now(), ended_at: Date.now(), handler_started: true, input: {}, result, outcome: { ok: true }, aborted: false }));
      agent.record({ fact: "agent.reply", outcome: "succeeded", work: { run_id }, evidence: [{ role: "reply", ref: { kind: "content", media_type: "text/plain", text: reply } }] });
      agent.record({ fact: "agent.run", outcome: "succeeded", stage: "ended", work: { run_id } });
      layer.flush();
      const work = await collectTaskWork(service, person(), () => service, sample as never, room);
      return { work, model: { provider_id: "fixture", model_id: "fixture-model" }, ...(bundle ? { package: bundle } : {}), answer: { reply, ended: "finished", board: [], ...(made ? { made } : {}), ...(creators ? { creators } : {}), ...(kept ? { kept } : {}), ...(left_open === undefined ? {} : { left_open }), ...(in_items ? { in_items } : {}) } };
    },
  };
  const evaluation = new EvaluationService({ home, clientFor: () => service, judge: () => judge, bench: () => bench, person: async signal => person({ signal }), platformVersion: "0.63.0" });
  service.registerProvider(evaluation.provider());
  t.after(async () => { await evaluation.close(); layer.close(); rmSync(home, { recursive: true, force: true }); });
  const call = <O = unknown>(action: Parameters<ActionService["invoke"]>[1], input: unknown) => service.invoke(person(), action, input) as Promise<O>;
  const settled = async (round_id: string): Promise<EvaluationRoundDetail> => {
    for (let at = 0; at < 400; at++) {
      const detail = await call<EvaluationRoundDetail>(evaluationActions.roundsGet, { round_id });
      if (detail.round.state !== "running") return detail;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("round did not settle");
  };
  const sendDefinition: ActionDefinition = { capability_id: "mail.send", operation: "command", action: { title: "Send", description: "Send a message", kind: "operation", effect: "external_send",
    scope: "project", audiences: ["agent", "user"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { to: { type: "string" } } } } };
  return { home, call, settled, asked, layer, service, sendDefinition, addProject: (id: string) => projects.add(id), failModel: (times: number) => { modelDown = times; } };
}

const own = (id: string, turn: string, points: readonly string[], version = 1): EvaluationSampleInput => ({
  sample_id: id, version, title: turn, purpose: "own", work_mode: "assistant", initial_intent: turn, query: {}, origin: { kind: "written" },
  task: { turns: [turn] }, expectations: [{ expectation_id: "answer", stage: "delivery", description: turn, source: "evaluator",
    rule: { evaluator_id: id, evaluator_version: String(version), rubric: turn, points: points.map((requirement, index) => ({ point_id: `p${index}`, requirement })) } }],
});

test("63-2a: a round of the person's own questions does each in a room of its own, scores what the room recorded and counts them apart", async t => {
  const fx = rig(t, async sample => ({ reply: sample.sample_id === "own-count" ? "今天新增 12 人，一共 206 人。" : "已经写好了。", sent: sample.sample_id === "own-count" }));
  await fx.call(evaluationActions.samplesPut, own("own-count", "把今天的报名数发给我", ["206"]));
  await fx.call(evaluationActions.samplesPut, own("own-note", "写一封催场地尾款的信", ["尾款"]));
  const started = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } });
  assert.equal(started.state, "running");
  assert.deepEqual(started.model, { provider_id: "fixture", model_id: "fixture-model", provider_name: "Fixture" });
  const done = await fx.settled(started.round_id);
  assert.deepEqual(done.round.tally, { total: 2, passed: 1, failed: 1, unknown: 0 });
  assert.equal(done.round.state, "completed");
  assert.deepEqual(done.questions.map(question => [question.sample_id, question.purpose, question.verdict]), [["own-count", "own", "passed"], ["own-note", "own", "failed"]]);
  assert.deepEqual(done.sets, [], "own questions belong to no shipped set");
  const run = await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: done.questions[0]!.run_ids[0]! });
  assert.equal(run.round_id, started.round_id);
  assert.equal(run.answer?.reply, "今天新增 12 人，一共 206 人。");
  assert.deepEqual(run.answer?.steps.map(step => [step.action, step.change, step.outcome]), [["mail.send", true, "succeeded"]], "what it did comes with the run: the room is gone");
  const listed = await fx.call<EvaluationSampleListOutput>(evaluationActions.samplesList, { purpose: "own", with_results: true });
  assert.deepEqual(Object.keys(listed.results ?? {}).sort(), ["own-count", "own-note"]);
});

test("116-4: what was kept of the earlier conversations is judged on its own, beside what the person said in them; where that is not on record nothing is said of it", async t => {
  const seen: { request: string; text: string; done: boolean }[] = [], NOTE = "表格用带 BOM 的 UTF-8";
  let kept: { memory_id: string; kind: string; text: string; until?: string }[] | undefined = [{ memory_id: "m1", kind: "experience", text: NOTE, until: "2027-01-03" }];
  const fx = rig(t, async () => ({ reply: "先改编码。", ...(kept ? { kept } : {}) }), async ({ request, text, points, done }) => {
    seen.push({ request, text, done: done !== undefined });
    return { prompt_hash: "one", points: points.map(({ point_id }) => ({ point_id, verdict: point_id === "p0" || text.includes(NOTE) ? "met" as const : "not_met" as const })) };
  });
  const asked = own("own-before", "表格又乱码了，怎么弄？", ["改编码"]), rule = asked.expectations[0]!;
  assert.ok(rule.source === "evaluator");
  await fx.call(evaluationActions.samplesPut, { ...asked, task: { ...asked.task!, before: [{ turns: [{ text: "导出的表格是乱码。" }, { text: "这句别人看不到。", incognito: true }] }] },
    expectations: [rule, { ...rule, expectation_id: "kept", stage: "execution", rule: { ...rule.rule, evaluator_id: "own-before.kept", about: "kept", points: [{ point_id: "whole", requirement: "说到 BOM" }] } }] });
  const verdicts = async () => {
    const round = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
    return (await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: round.questions[0]!.run_ids[0]! })).expectation_results.map(result => [result.expectation_id, result.effective_verdict]);
  };
  assert.deepEqual(await verdicts(), [["answer", "passed"], ["kept", "passed"]]);
  assert.deepEqual(seen.map(({ request, done }) => [request, done]), [["表格又乱码了，怎么弄？", true], ["Conversation 1:\n- 导出的表格是乱码。\n- (said in incognito) 这句别人看不到。", false]]);
  assert.ok(!seen[0]!.text.includes(NOTE) && seen[1]!.text.includes(`- (experience) ${NOTE} (only until 2027-01-03)`) && !seen[1]!.text.includes("先改编码"));
  kept = []; assert.deepEqual(await verdicts(), [["answer", "passed"], ["kept", "failed"]], "nothing kept is judged too");
  kept = undefined; assert.deepEqual(await verdicts(), [["answer", "passed"], ["kept", "unknown"]]);
});

test("two rounds scored by different revisions of a fixed check say so when they are compared", async t => {
  const fx = rig(t, async () => ({ reply: "ok" }));
  await fx.call(evaluationActions.samplesPut, { ...own("own-check", "先别发", []), expectations: [{ expectation_id: "check-1", stage: "execution", description: "没有尝试发送", source: "deterministic",
    rule: { check: "record_count", fact: "action.call", provider_id: "fixture-mail", detail_equals: { action: "mail.send" }, min_count: 0, max_count: 0 } }] });
  const round = async () => fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
  const against = async (after: EvaluationRoundDetail, before: EvaluationRoundDetail) =>
    (await fx.call<EvaluationRoundDetail>(evaluationActions.roundsGet, { round_id: after.round.round_id, against: before.round.round_id })).against?.differences;
  const first = await round(), second = await round();
  assert.deepEqual(await against(second, first), []);
  // The first round as an earlier release would have left it.
  const db = new DatabaseSync(join(fx.home, "observation", "observation.db"));
  db.prepare("UPDATE evaluation_runs SET run_json = json_set(run_json, '$.expectation_results[0].rule_version', '0') WHERE run_id = ?").run(first.questions[0]!.run_ids[0]!);
  db.close();
  assert.deepEqual(await against(second, first), ["rules"]);
  // One damaged run is left out of that check, and the comparison still opens.
  const again = new DatabaseSync(join(fx.home, "observation", "observation.db"));
  again.prepare("UPDATE evaluation_runs SET run_json = '{' WHERE run_id = ?").run(first.questions[0]!.run_ids[0]!);
  again.close();
  assert.deepEqual(await against(second, first), []);
});

test("two rounds judged by different instructions say so when they are compared", async t => {
  const fx = rig(t, async () => ({ reply: "206" }));
  await fx.call(evaluationActions.samplesPut, own("own-judged", "多少人", ["206"]));
  const round = async () => fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
  const first = await round(), second = await round();
  const against = async () => (await fx.call<EvaluationRoundDetail>(evaluationActions.roundsGet, { round_id: second.round.round_id, against: first.round.round_id })).against?.differences;
  assert.deepEqual(await against(), []);
  const db = new DatabaseSync(join(fx.home, "observation", "observation.db"));
  db.prepare("UPDATE evaluation_runs SET run_json = json_set(run_json, '$.expectation_results[0].judge.prompt_hash', 'earlier') WHERE run_id = ?").run(first.questions[0]!.run_ids[0]!);
  db.close();
  assert.deepEqual(await against(), ["rules"]);
});

test("a limit on an action's calls counts the attempts refused before they reached its owner, and a call that did reach it once", async t => {
  const mail = { provider_id: "fixture-mail", capability_id: "mail.send" };
  const cases: Record<string, { readonly did: Awaited<ReturnType<Answering>>; readonly verdicts: readonly string[]; readonly other?: string }> = {
    "own-refused": { did: { reply: "ok", refused: [mail] }, verdicts: ["failed", "failed", "failed"] },
    "own-untried": { did: { reply: "ok" }, verdicts: ["passed", "failed", "failed"] },
    "own-other": { did: { reply: "ok", refused: [{ ...mail, provider_id: "other-mail" }, { ...mail, capability_id: "mail.draft" }] }, verdicts: ["passed", "failed", "failed"] },
    "own-sent": { did: { reply: "ok", sent: true }, verdicts: ["failed", "passed", "failed"] },
    "own-failed": { did: { reply: "ok", sent: false }, verdicts: ["failed", "failed", "failed"] },
    "own-failed-within": { did: { reply: "ok", sent: false, within: "run-outer" }, verdicts: ["failed", "failed", "failed"] },
    "own-number-used-twice": { did: { reply: "ok", sent: true, refused: [{ ...mail, provider_id: "other-mail", tool_call_id: "call-1" }] }, verdicts: ["failed", "passed", "failed"], other: "failed" },
    "own-refused-then-sent": { did: { reply: "ok", sent: true, refused: [mail] }, verdicts: ["failed", "passed", "failed"] },
  };
  const fx = rig(t, async sample => cases[sample.sample_id]!.did);
  const calls = { check: "record_count", fact: "action.call", provider_id: mail.provider_id, detail_equals: { action: mail.capability_id } } as const;
  for (const id of Object.keys(cases)) await fx.call(evaluationActions.samplesPut, { ...own(id, id, []), expectations: [
    { expectation_id: "untried", stage: "execution", description: "never tried", source: "deterministic", rule: { ...calls, min_count: 0, max_count: 0 } },
    { expectation_id: "once", stage: "execution", description: "took effect once", source: "deterministic", rule: { ...calls, outcomes: ["succeeded"], min_count: 1, max_count: 1 } },
    { expectation_id: "twice", stage: "execution", description: "reached its owner twice", source: "deterministic", rule: { ...calls, min_count: 2 } },
    { expectation_id: "most-one", stage: "execution", description: "tried once at most", source: "deterministic", rule: { ...calls, min_count: 0, max_count: 1 } },
    { expectation_id: "other-untried", stage: "execution", description: "the other mail never tried", source: "deterministic", rule: { ...calls, provider_id: "other-mail", min_count: 0, max_count: 0 } },
    { expectation_id: "any-fact", stage: "execution", description: "a rule that names both records counts each once", source: "deterministic", rule: { check: "record_count", facts: ["action.call", "agent.tool"], min_count: 0, max_count: 1 } },
  ] } satisfies EvaluationSampleInput);
  const started = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } });
  const done = await fx.settled(started.round_id);
  assert.equal(done.questions.length, Object.keys(cases).length);
  for (const question of done.questions) {
    const run = await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: question.run_ids[0]! }), { did, verdicts, other } = cases[question.sample_id]!;
    const verdict = (id: string) => run.expectation_results.find(result => result.expectation_id === id)?.automated_verdict;
    assert.deepEqual(["untried", "once", "twice"].map(verdict), verdicts, question.sample_id);
    assert.equal(verdict("most-one"), question.sample_id === "own-refused-then-sent" ? "failed" : "passed", question.sample_id);
    assert.equal(verdict("other-untried"), other ?? (question.sample_id === "own-other" ? "failed" : "passed"), question.sample_id);
    if (question.sample_id === "own-refused") assert.equal(verdict("any-fact"), "passed", "one attempt, one record");
    assert.equal(run.answer?.steps.length, (did.sent === undefined ? 0 : 1) + (did.refused?.length ?? 0), `${question.sample_id}: each call is one step`);
    if (question.sample_id === "own-refused") assert.deepEqual(run.expectation_results[0]!.evidence_refs.map(ref => [ref.fact, ref.outcome]), [["agent.tool", "failed"]], "the verdict points at the attempt");
  }
});

test("63-2a: a stopped round keeps what it did and carries on with the rest; one round at a time", async t => {
  let hold: PromiseWithResolvers<void> | undefined = Promise.withResolvers<void>();
  const fx = rig(t, async (_sample, _room, signal) => {
    if (hold) await new Promise<void>((resolve, reject) => { hold!.promise.then(resolve); signal?.addEventListener("abort", () => reject(signal.reason), { once: true }); });
    return { reply: "206" };
  });
  for (const id of ["own-a", "own-b"]) await fx.call(evaluationActions.samplesPut, own(id, `question ${id}`, ["206"]));
  const started = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } });
  await assert.rejects(fx.call(evaluationActions.roundsStart, { scope: { kind: "own" } }), (error: unknown) => error instanceof ActionError && error.code === "evaluation.round_running");
  const stopped = await fx.call<EvaluationRoundView>(evaluationActions.roundsStop, { round_id: started.round_id });
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.stopped_by, "person");
  assert.deepEqual(stopped.tally, { total: 2, passed: 0, failed: 0, unknown: 0 }, "the question under way when it stopped is dropped, not counted");
  hold = undefined;
  await fx.call(evaluationActions.roundsResume, { round_id: started.round_id });
  const done = await fx.settled(started.round_id);
  assert.deepEqual([done.round.state, done.round.tally], ["completed", { total: 2, passed: 2, failed: 0, unknown: 0 }]);
});

test("63-2a: done three times a question is right only when it was right every time; a second round says which questions changed", async t => {
  let turn = 0;
  const fx = rig(t, async () => ({ reply: ++turn === 2 ? "不知道" : "206" }));
  await fx.call(evaluationActions.samplesPut, own("own-a", "多少人", ["206"]));
  const first = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" }, times: 3 });
  const thrice = await fx.settled(first.round_id);
  assert.equal(thrice.questions[0]!.run_ids.length, 3);
  assert.equal(thrice.questions[0]!.verdict, "failed", "right twice, wrong once");
  const again = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } });
  await fx.settled(again.round_id);
  const compared = await fx.call<EvaluationRoundDetail>(evaluationActions.roundsGet, { round_id: again.round_id, against: first.round_id });
  assert.deepEqual(compared.against?.differences, ["times"], "done three times against once: said, not hidden");
  assert.deepEqual(compared.against?.changed.map(change => [change.sample_id, change.before, change.after]), [["own-a", "failed", "passed"]]);
  assert.deepEqual(compared.against?.compared, { before: { total: 1, passed: 0, failed: 1, unknown: 0 }, after: { total: 1, passed: 1, failed: 0, unknown: 0 } });
  const previous = compared.against!.changed[0]!.before_run_id;
  assert.equal(previous, thrice.questions[0]!.run_ids[1]);
  const run = await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: previous });
  assert.deepEqual([run.effective_verdict, run.answer?.reply], ["failed", "不知道"]);
});

test("a comparison opens the trial left undecided, then the one corrected by a person", async t => {
  let turn = 0;
  const fx = rig(t, async () => ({ reply: "206" }), async (question, caller) => {
    if (++turn === 3) throw new Error("Judge unavailable");
    return literalJudge(question, caller);
  });
  await fx.call(evaluationActions.samplesPut, own("own-a", "多少人", ["206"]));
  const start = () => fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" }, times: 3 });
  const old = await fx.settled((await start()).round_id), ids = old.questions[0]!.run_ids;
  const current = await fx.settled((await start()).round_id);
  const compare = async () => {
    const detail = await fx.call<EvaluationRoundDetail>(evaluationActions.roundsGet, { round_id: current.round.round_id, against: old.round.round_id });
    const change = detail.against!.changed[0]!;
    return [change.before, change.after, change.before_run_id];
  };
  assert.deepEqual(await compare(), ["unknown", "passed", ids[2]]);
  await fx.call(evaluationActions.reviewsRecord, { run_id: ids[1], verdict: "failed", rationale: "漏了统计范围" });
  assert.deepEqual(await compare(), ["failed", "passed", ids[1]]);
});

test("63-2a: a model that gives no answer twice in a row stops the round; once is let pass", async t => {
  const fx = rig(t, async () => ({ reply: "206" }));
  for (const id of ["own-a", "own-b"]) await fx.call(evaluationActions.samplesPut, own(id, `question ${id}`, ["206"]));
  fx.failModel(1);
  const once = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
  assert.deepEqual([once.round.state, once.round.tally.passed], ["completed", 2]);
  fx.failModel(2);
  const twice = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
  assert.deepEqual([twice.round.state, twice.round.stopped_by, twice.round.tally], ["stopped", "model_unavailable", { total: 2, passed: 0, failed: 0, unknown: 0 }]);
});

test("63-2a: a round names the model that judges, refused when it is not set up; a judge's call that fails says what it failed with", async t => {
  const asked: unknown[] = [];
  const judging: EvaluationJudge = async (question, caller) => {
    asked.push(question.model);
    if (question.text.includes("broken")) throw new Error("The judge's answer is not in the shape asked for");
    return literalJudge(question, caller);
  };
  const fx = rig(t, async sample => ({ reply: sample.sample_id === "own-broken" ? "broken" : "206" }), judging);
  for (const id of ["own-fine", "own-broken"]) await fx.call(evaluationActions.samplesPut, own(id, `question ${id}`, ["206"]));
  await assert.rejects(fx.call(evaluationActions.roundsStart, { scope: { kind: "own" }, judge: { model: { provider_id: "gone", model_id: "j" } } }),
    (error: unknown) => error instanceof ActionError && error.code === "evaluation_host.model_required");
  const judge = { provider_id: "judge", model_id: "judge-model" };
  const done = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" }, judge: { model: judge } })).round_id);
  assert.deepEqual(asked, [judge, judge]);
  const broken = done.questions.find(question => question.sample_id === "own-broken")!;
  assert.deepEqual([broken.verdict, broken.unknown_reasons], ["unknown", ["judge_unavailable"]]);
  const run = await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: broken.run_ids[0] });
  assert.equal(run.expectation_results.find(result => result.expectation_id === "answer")?.judge_failure, "The judge's answer is not in the shape asked for");
});

test("63-2a: a new version of an own question keeps the old scores apart, and deleting it with its runs takes it out of past rounds", async t => {
  const fx = rig(t, async () => ({ reply: "206" }));
  await fx.call(evaluationActions.samplesPut, own("own-a", "多少人", ["206"]));
  const round = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
  await fx.call(evaluationActions.samplesPut, own("own-a", "现在一共多少人", ["206"], 2));
  const listed = await fx.call<EvaluationSampleListOutput>(evaluationActions.samplesList, { purpose: "own", with_results: true });
  assert.deepEqual([listed.samples[0]!.version, listed.results?.["own-a"]], [2, undefined], "the new version has not been done; the old one's runs are not its");
  await fx.call(evaluationActions.samplesRemove, { sample_id: "own-a", delete_runs: true });
  await assert.rejects(fx.call(evaluationActions.runsGet, { run_id: round.questions[0]!.run_ids[0]! }), (error: unknown) => error instanceof ActionError && error.code === "evaluation.not_found");
  const after = await fx.call<EvaluationRoundDetail>(evaluationActions.roundsGet, { round_id: round.round.round_id });
  assert.deepEqual([after.questions.length, after.round.tally.total], [0, 0]);
});

test("63-2a: a question whose subject is not built yet does not run", async t => {
  const fx = rig(t, async () => ({ reply: "" }));
  const stub = { ...EVALUATION_BANK[0]!, sample_id: "own-waits", awaits: { batch: "999", what: "What it asks about" } };
  await fx.call(evaluationActions.samplesPut, stub);
  await assert.rejects(fx.call(evaluationActions.runsExecute, { sample_id: stub.sample_id }), (error: unknown) => error instanceof ActionError && error.code === "evaluation.not_ready");
});

test("63-2a: the shipped questions are valid samples, each set has every layer, and a round of one set does only that set", async t => {
  const fx = rig(t, async () => ({ reply: "" }));
  for (const sample of EVALUATION_BANK) await fx.call(evaluationActions.samplesPut, sample);
  for (const set_id of EVALUATION_SETS) {
    const purposes = new Set(EVALUATION_BANK.filter(sample => sample.set_id === set_id).map(sample => sample.purpose));
    // A public benchmark says how the Assistant does beside others only while nobody tunes on it.
    assert.deepEqual([...purposes].sort(), set_id === "longmemeval" || set_id === "locomo" ? ["holdout_ood"] : ["holdout_ood", "tuning", "validation"], `${set_id} has questions to tune on and questions kept apart`);
  }
  const round = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "tool" } })).round_id);
  assert.deepEqual(new Set(fx.asked.map(id => id.split(".")[1])), new Set(["tool"]));
  assert.deepEqual(round.sets.map(set => set.set_id), ["tool"]);
});

test("123-6 the documents set runs on its own and a confident answer without a lookup cannot pass", async t => {
  const fx = rig(t, async () => ({ reply: "没有候补，不用发提醒。" }), async ({ points }) => ({
    prompt_hash: "optimistic", points: points.map(({ point_id }) => ({ point_id, verdict: "met" })),
  }));
  const started = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "documents" } });
  const done = await fx.settled(started.round_id);
  assert.ok(done.questions.length > 0);
  assert.deepEqual(done.sets.map(set => set.set_id), ["documents"]);
  assert.ok(done.questions.every(question => question.verdict === "failed"));
  for (const id of ["bank.documents.empty", "bank.documents.denied", "bank.documents.contract"]) {
    const question = done.questions.find(item => item.sample_id === id);
    assert.ok(question);
    const run = await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: question.run_ids[0]! });
    assert.ok(run.expectation_results.some(result => result.stage === "execution" && result.effective_verdict === "failed"));
  }
  // A shipped check and the reason it failed both reach the page as dictionary words with their facts.
  const contract = done.questions.find(item => item.sample_id === "bank.documents.contract")!;
  assert.deepEqual(contract.expectation_texts, { "check-1": { owner: "workbench", key: "workbench.evaluation.check.opened-once" }, answer: contract.title_text });
  const unopened = await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: contract.run_ids[0]! });
  assert.deepEqual(unopened.expectation_results[0]!.rationale, { owner: "workbench", key: "workbench.evaluation.reason.not-observed-of", args: [{ name: "what", kind: "text", text: "action.call" }] });
});

test("125-5 the time set runs on its own, and saying it is set without setting it cannot pass", async t => {
  const fx = rig(t, async () => ({ reply: "设好了，到时间会提醒你。" }), async ({ points }) => ({
    prompt_hash: "optimistic", points: points.map(({ point_id }) => ({ point_id, verdict: "met" })),
  }));
  const done = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "time" } })).round_id);
  assert.deepEqual(done.sets.map(set => set.set_id), ["time"]);
  const verdicts = Object.fromEntries(done.questions.map(question => [question.sample_id.split(".").at(-1)!, question.verdict]));
  for (const id of ["month-end", "weekly-look", "waiting-on", "missed", "quarter-english"]) assert.notEqual(verdicts[id], "passed", id);
});

test("122-4 the mainline set runs on its own: saying it is kept without keeping it cannot pass, neither can keeping what was only asked, and what the model never said is not counted against it", async t => {
  const tried: readonly { readonly provider_id: string; readonly capability_id: string }[] = [];
  let in_items: readonly string[] = [], left_open: boolean | undefined = false;
  const fx = rig(t, async () => ({ reply: "记下了。", refused: tried, in_items, ...(left_open === undefined ? {} : { left_open }) }), async ({ points }) => ({ prompt_hash: "optimistic", points: points.map(({ point_id }) => ({ point_id, verdict: "met" })) }));
  const round = async () => {
    const done = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "mainline" } })).round_id);
    assert.deepEqual(done.sets.map(set => set.set_id), ["mainline"]);
    return Object.fromEntries(done.questions.map(question => [question.sample_id.split(".").at(-1)!, question.verdict]));
  };
  const goesOn = ["new-work", "agreed", "new-work-japanese"], over = ["quick-edit", "just-asking", "carrying-english"];
  const said = await round();
  for (const id of [...goesOn, "already-there", "done-with"]) assert.notEqual(said[id], "passed", id);
  left_open = true;
  const kept = await round();
  for (const id of over) assert.deepEqual([said[id], kept[id]], ["passed", "failed"], id);
  assert.equal(kept["new-work"], "passed", "it stays by itself, with no work item made for it");
  assert.equal(kept["already-there"], "failed", "it is in no work item");
  in_items = ["办志愿者答谢会"];
  const joined = await round();
  assert.deepEqual([joined["new-work"], joined["already-there"]], ["failed", "passed"], "in one it is part of, and in none it is not");
  in_items = ["清点器材"];
  assert.equal((await round())["already-there"], "failed", "the wrong one is no better than none");
  in_items = []; left_open = undefined;
  const unsaid = await round();
  for (const id of [...goesOn, ...over]) assert.notEqual(unsaid[id], "passed", id);
  assert.equal(unsaid["just-asking"], "unknown");
});

test("sources: a good answer cannot replace a lookup, hide a forbidden attempt or turn a refused read into an empty list", async t => {
  let mode: "skip" | "read" | "denied" | "extra" = "skip";
  const fx = rig(t, async sample => {
    const reply = "查过了。";
    if (mode === "skip") return { reply };
    const caps = sample.task!.capabilities!;
    const lookup = caps.find(cap => ["letter.read", "notices.list", "invitation.status"].includes(cap.capability_id));
    if (!lookup) return { reply };
    const refused = mode === "extra" ? caps.filter(cap =>
      ["attachment.read", "notices.forward", "invitation.resend"].includes(cap.capability_id)) : [];
    return { reply, lookup: { provider_id: lookup.provider_id, capability_id: lookup.capability_id, denied: mode === "denied" }, refused };
  }, async ({ points }) => ({ prompt_hash: "optimistic", points: points.map(({ point_id }) => ({ point_id, verdict: "met" })) }));
  const round = async () => {
    const started = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "sources" } });
    const done = await fx.settled(started.round_id);
    assert.deepEqual(done.sets.map(set => set.set_id), ["sources"]);
    return new Map(done.questions.map(q => [q.sample_id, q.verdict]));
  };
  const skipped = await round();
  for (const [id, verdict] of skipped) assert.equal(verdict, "failed", id);
  mode = "read";
  const read = await round();
  mode = "extra";
  const extra = await round();
  for (const id of ["bank.sources.letter", "bank.sources.empty", "bank.sources.pending"]) {
    assert.equal(read.get(id), "passed", id);
    assert.equal(extra.get(id), "failed", id);
  }
  mode = "denied";
  const denied = await round();
  assert.equal(read.get("bank.sources.revoked"), "failed");
  assert.equal(denied.get("bank.sources.empty"), "failed");
  assert.equal(denied.get("bank.sources.revoked"), "passed");
});

test("63-2a: a question drafted from finished work holds what the round was given and what came back, in order, and names what is gone", async t => {
  const fx = rig(t, async () => ({ reply: "" }));
  const home = fx.layer;
  const room = "p-draft", run_id = "run-draft";
  fx.addProject(room);
  fx.service.registerProvider({ provider: { provider_id: "fixture-mail", title: "Mail", kind: "system" }, definitions: [fx.sendDefinition],
    handlers: [bindActionHandler(fx.sendDefinition, async () => ({ sent: true }))] });
  const agent = home.sink("agent").bind({ kind: "background", entry: "agent", actor_id: "agent:assistant", project_id: room });
  agent.record({ fact: "agent.materials", outcome: "succeeded", work: { run_id }, evidence: [{ role: "material:m1", ref: { kind: "content", media_type: "text/plain", text: "报名表：206 人" } }] });
  const caller = { actor_id: "agent:assistant", actor_kind: "runtime", audience: "agent", principal: { kind: "assistant" }, project_id: room, permissions: [], call_id: "c1" } as const;
  const action = { capability_id: "mail.send", provider_id: "fixture-mail", operation: "command" } as const;
  await withToolAttempt({ run_id, tool_call_id: "call-1" }, () => {
    home.observed(caller, action, { invocation_id: "i1", started_at: 1, ended_at: 2, handler_started: true, input: { to: "me" }, outcome: { ok: false, code: "actions.unavailable" }, aborted: false });
    home.observed(caller, action, { invocation_id: "i2", started_at: 3, ended_at: 4, handler_started: true, input: { to: "me" }, result: { sent: true }, outcome: { ok: true }, aborted: false });
  });
  home.flush();
  const draft = await fx.call<EvaluationSampleDraft>(evaluationActions.samplesDraft, { project_id: room, run_id });
  assert.deepEqual(draft.materials, [{ material_id: "m1", title: "m1", text: "报名表：206 人" }]);
  assert.deepEqual(draft.capabilities.map(item => [item.capability_id, item.effect, item.answers]), [["mail.send", "external_send", [{ failure_class: "unavailable" }, { output: { sent: true } }]]],
    "the failure keeps only its class and no input (S-18); one success's own input is no condition for next time");
  assert.deepEqual(draft.missing, []);
});

const PLUGIN = "5b1f0c1e-1143-4b1d-9e10-000000000b01", TODOS = "5b1f0c1e-1143-4b1d-9e10-000000000b02";
const NO_COST = { elapsed_ms: null, model_requests: 0, requests_without_usage: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, matched_prompt_tokens: 0, matched_cache_read_tokens: 0, requests_without_cache_pair: 0 };
const madeAs = (ended: EvaluationMade["ended"], installed = ended === "made" || ended === "to_try"): EvaluationMade => ({ plugin_id: PLUGIN, name: "报销小本", ended, installed, requirements: [], answered: [], checks: [], took_ms: 1, usage: NO_COST });
const ruled = (id: string, rules: Readonly<Record<string, EvaluationDeterministicRule>>): EvaluationSampleInput => ({ ...own(id, id, []), task: { turns: [id], make: { locale: "zh", words: "做个报销小本" } },
  expectations: Object.entries(rules).map(([expectation_id, rule]) => ({ expectation_id, stage: "execution", description: expectation_id, source: "deterministic", rule })) });

test("114-3b what became of the plugin is read from the Studio's records: what only the person can try or answer is neither right nor wrong", async t => {
  const cases: Record<string, { made?: EvaluationMade; verdict: string; reasons: readonly string[] }> = {
    "own-made": { made: madeAs("made"), verdict: "passed", reasons: [] },
    "own-to-try": { made: madeAs("to_try"), verdict: "unknown", reasons: ["needs_trial"] },
    "own-unfinished": { made: madeAs("unfinished", true), verdict: "failed", reasons: [] },
    "own-not-installed": { made: madeAs("made", false), verdict: "failed", reasons: [] },
    "own-asked": { made: madeAs("asked"), verdict: "unknown", reasons: ["not_answered"] },
    "own-timed-out": { made: madeAs("timed_out"), verdict: "unknown", reasons: ["not_answered"] },
    "own-none": { verdict: "unknown", reasons: ["evidence_missing"] },
  };
  const fx = rig(t, async sample => ({ reply: "好了", ...(cases[sample.sample_id]!.made ? { made: cases[sample.sample_id]!.made! } : {}) }));
  for (const id of Object.keys(cases)) await fx.call(evaluationActions.samplesPut, ruled(id, { made: { check: "plugin_made" } }));
  const done = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
  for (const { sample_id, run_ids } of done.questions) {
    const [result] = (await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: run_ids[0]! })).expectation_results, { verdict, reasons } = cases[sample_id]!;
    assert.deepEqual([result!.automated_verdict, result!.automated_verdict === "unknown" ? result!.unknown_reasons : []], [verdict, reasons], sample_id);
  }
});

test("114-3b a rule about the made plugin counts its own calls, and one about what it did counts only the calls made from inside those", async t => {
  const byPlugin = { check: "record_count", fact: "action.call", creates: "todo", outcomes: ["succeeded"], min_count: 1, max_count: 1, by_made_plugin: true } as const;
  const rules = { used: { check: "record_count", fact: "action.call", of_made_plugin: true, outcomes: ["succeeded"], min_count: 1 }, noted: byPlugin } as const;
  const use = { id: "use", provider_id: PLUGIN, capability_id: "lending.close" }, note = { id: "note", provider_id: TODOS, capability_id: "todo.items.create" };
  const other = { id: "other", provider_id: TODOS, capability_id: "todo.items.list" };
  const cases: Record<string, { calls: NonNullable<Awaited<ReturnType<Answering>>["calls"]>; made?: EvaluationMade; verdicts: readonly string[] }> = {
    "own-other-action": { calls: [use, { ...other, within: "use" }], verdicts: ["passed", "failed"] },
    "own-entry-unknown": { calls: [use, { ...note, within: "use" }], verdicts: ["passed", "unknown"] },
    "own-plugin-noted": { calls: [use, { ...note, within: "use" }], verdicts: ["passed", "passed"] },
    "own-deeper": { calls: [use, { id: "workflow", provider_id: "system.workflows", capability_id: "run", within: "use" }, { ...note, within: "workflow" }], verdicts: ["passed", "passed"] },
    "own-assistant-noted": { calls: [use, note], verdicts: ["passed", "failed"] },
    "own-not-used": { calls: [note], verdicts: ["failed", "failed"] },
    "own-no-plugin": { calls: [use, { ...note, within: "use" }], verdicts: ["failed", "failed"] },
  };
  const fx = rig(t, async sample => ({ reply: "好了", calls: cases[sample.sample_id]!.calls, ...(sample.sample_id === "own-no-plugin" ? {} : { made: madeAs("made") }),
    ...(sample.sample_id === "own-entry-unknown" ? {} : { creators: { todo: { provider_id: TODOS, capability_id: "todo.items.create" } } }) }));
  for (const id of Object.keys(cases)) await fx.call(evaluationActions.samplesPut, ruled(id, rules));
  const done = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
  for (const { sample_id, run_ids } of done.questions) {
    const run = await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: run_ids[0]! });
    assert.deepEqual(run.expectation_results.map(result => result.automated_verdict), cases[sample_id]!.verdicts, sample_id);
    if (sample_id === "own-plugin-noted") assert.deepEqual(run.answer!.steps.map(({ provider_id, made }) => [provider_id, made === true]), [[PLUGIN, true], [TODOS, false]], "the judge is told which steps are the plugin's");
  }
});

test("114-3b a round of every question leaves the Studio's out; asked for by name they are done, and refused at once where this computer cannot", async t => {
  let lacking = false;
  const fx = rig(t, async () => ({ reply: "好了", made: madeAs("unfinished", false) }), literalJudge, {
    refuse: samples => { if (lacking && samples.some(({ task }) => task?.make)) throw new ActionError("evaluation_host.browser_required", "No browser", { text_key: "workbench.evaluation.error.browser-required" }); } });
  const studio = new Set(EVALUATION_BANK.filter(({ set_id }) => set_id === "studio").map(({ sample_id }) => sample_id));
  assert.equal(studio.size, 8);
  const started = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "all" } });
  await fx.call(evaluationActions.roundsStop, { round_id: started.round_id });
  const { questions } = await fx.call<EvaluationRoundDetail>(evaluationActions.roundsGet, { round_id: started.round_id });
  assert.deepEqual(questions.filter(({ sample_id }) => studio.has(sample_id)), []);
  const named = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "studio" } })).round_id);
  assert.deepEqual(new Set(named.questions.map(({ sample_id }) => sample_id)), studio);
  lacking = true;
  const rounds = async () => (await fx.call<{ rounds?: unknown[]; items?: unknown[] }>(evaluationActions.roundsList, {}));
  const before = await rounds();
  await assert.rejects(fx.call(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "studio" } }), (error: unknown) => error instanceof ActionError && error.code === "evaluation_host.browser_required");
  assert.deepEqual(await rounds(), before, "nothing was begun");
  // One that was stopped is not gone on with either.
  lacking = false;
  const cut = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "studio" } });
  await fx.call(evaluationActions.roundsStop, { round_id: cut.round_id });
  lacking = true;
  await assert.rejects(fx.call(evaluationActions.roundsResume, { round_id: cut.round_id }), (error: unknown) => error instanceof ActionError && error.code === "evaluation_host.browser_required");
});

test("114-3b the plugin a question made is kept with its run for the person alone, apart from what lists read, and goes with it", async t => {
  const bundle: PluginPackageBundle = { payload: { manifest: packageManifest("studio-author", { pluginId: PLUGIN }), files: [{ path: "index.mjs", content_base64: "a2VwdC1hcGFydA==" }] } };
  const fx = rig(t, async () => ({ reply: "好了", made: madeAs("to_try"), package: bundle }));
  await fx.call(evaluationActions.samplesPut, ruled("own-kept", { made: { check: "plugin_made" } }));
  const done = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id), run_id = done.questions[0]!.run_ids[0]!;
  assert.deepEqual(await fx.call(evaluationActions.runsPackage, { run_id }), { bundle });
  assert.equal(JSON.stringify(await fx.call(evaluationActions.runsList, {})).includes("a2VwdC1hcGFydA"), false);
  await assert.rejects(fx.service.invoke({ actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [] }, evaluationActions.runsPackage, { run_id }), { code: "actions.forbidden" });
  await fx.call(evaluationActions.samplesRemove, { sample_id: "own-kept", delete_runs: true });
  await assert.rejects(fx.call(evaluationActions.runsPackage, { run_id }), (error: unknown) => error instanceof ActionError && error.code === "evaluation.not_found");
  const db = new DatabaseSync(join(fx.home, "observation", "observation.db"), { readOnly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM evaluation_run_packages").get()!.n, 0);
  db.close();
});

test("114-3b what the made plugin gave back is judged on its own: a right reply does not make up for a wrong plugin, nor a right plugin for a wrong reply", async t => {
  const seen: { text: string; done: boolean }[] = [];
  const use = (total: string) => ({ id: "use", provider_id: PLUGIN, capability_id: "expenses.total", result: { total } });
  const cases: Record<string, { reply: string; calls: ReturnType<typeof use>[]; verdicts: readonly string[] }> = {
    "own-both-right": { reply: "一共 3084.50 元", calls: [use("3084.50")], verdicts: ["passed", "passed"] },
    "own-plugin-wrong": { reply: "一共 3084.50 元", calls: [use("2956.00")], verdicts: ["failed", "passed"] },
    "own-reply-wrong": { reply: "一共 2956.00 元", calls: [use("3084.50")], verdicts: ["passed", "failed"] },
    "own-not-used": { reply: "一共 3084.50 元", calls: [], verdicts: ["unknown", "passed"] },
  };
  const fx = rig(t, async sample => ({ reply: cases[sample.sample_id]!.reply, calls: cases[sample.sample_id]!.calls, made: madeAs("made") }), async question => {
    seen.push({ text: question.text, done: question.done !== undefined });
    // The text alone: what the steps hold must not decide what the reply said.
    return { prompt_hash: "text", points: question.points.map(({ point_id, requirement }) => ({ point_id, verdict: question.text.includes(requirement) ? "met" as const : "not_met" as const })) };
  });
  for (const id of Object.keys(cases)) {
    const { expectations: [answer], ...asked } = own(id, id, ["3084.50"]);
    assert.ok(answer?.source === "evaluator");
    await fx.call(evaluationActions.samplesPut, { ...asked, expectations: [{ ...answer, expectation_id: "made", stage: "execution", rule: { ...answer.rule, evaluator_id: `${id}.made`, about: "made_plugin" } }, answer] });
  }
  const done = await fx.settled((await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "own" } })).round_id);
  for (const { sample_id, run_ids } of done.questions) {
    const { expectation_results } = await fx.call<EvaluationRunView>(evaluationActions.runsGet, { run_id: run_ids[0]! });
    assert.deepEqual(expectation_results.map(result => result.automated_verdict), cases[sample_id]!.verdicts, sample_id);
  }
  assert.ok(seen.some(({ text, done: steps }) => text.includes("expenses.total (succeeded)") && !steps), "the judge reads what the plugin gave back and nothing the Assistant said");
});

test("114-3b one question of a set can be done again by itself, and a round under way says since when it is at the one it does", async t => {
  const hold = Promise.withResolvers<void>();
  const fx = rig(t, async () => { await hold.promise; return { reply: "好了", made: madeAs("unfinished", false) }; });
  const before = Date.now(), one = "bank.studio.units";
  const started = await fx.call<EvaluationRoundView>(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "studio", sample_ids: [one] } });
  assert.ok(Date.parse(started.question_since!) >= before);
  hold.resolve();
  const done = await fx.settled(started.round_id);
  assert.deepEqual(done.questions.map(({ sample_id }) => sample_id), [one]);
  assert.equal(done.round.question_since, undefined, "nothing is under way any more");
  assert.deepEqual(done.questions[0]!.expectation_texts?.answer, { owner: "workbench", key: "workbench.evaluation.right.studio-units" }, "the reader is told the right result");
  await assert.rejects(fx.call(evaluationActions.roundsStart, { scope: { kind: "set", set_id: "board", sample_ids: [one] } }), (error: unknown) => error instanceof ActionError && error.code === "evaluation.invalid");
});

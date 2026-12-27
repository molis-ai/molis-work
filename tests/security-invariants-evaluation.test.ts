import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  ActionError,
  LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext,
  type ActionDefinition,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  EVALUATION_PROVIDER_ID,
  evaluationActions,
  type EvaluationRoundView,
  type EvaluationSampleInput,
  type EvaluationSampleListOutput,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { createHostObservation, observationPluginDataCleared } from "@molis-ai/molis-work-app-local-host/testing";
import { EvaluationService, type EvaluationBench } from "@molis-ai/molis-work-service-evaluation";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import { observed } from "./fixtures/observation-block.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
installHostUiText();

const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

const person = (extra: Partial<ActionCallContext> = {}): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user", principal: { kind: "human", entry: "workbench" },
  project_id: null,
  permissions: [],
  ...extra,
});

const pluginCaller = (pluginId: string): ActionCallContext =>
  person({
    actor_id: `plugin:${pluginId}`,
    audience: "plugin", principal: { kind: "plugin", plugin_uuid: {
      plugin_id: pluginId,
      install_id: `${pluginId}-install`,
      actor_id: `plugin:${pluginId}`,
      project_id: null,
      declaration: { manifest: {} as never },
      assertActive: () => {},
    }.plugin_id },
    host_plugin: {
      plugin_id: pluginId,
      install_id: `${pluginId}-install`,
      actor_id: `plugin:${pluginId}`,
      project_id: null,
      declaration: { manifest: {} as never },
      assertActive: () => {},
    },
  });

function sampleFixture(overrides: Partial<EvaluationSampleInput> = {}): EvaluationSampleInput {
  return {
    sample_id: "sample-sec-1",
    version: 1,
    title: "安全隔离样本",
    purpose: "validation",
    work_mode: "manual_plugin",
    project_id: null,
    initial_intent: "核验评测边界与隔离规则",
    query: { all_projects: true, fact: "notes.saved" },
    expectations: [
      {
        expectation_id: "exp-saved",
        stage: "execution",
        description: "应观察到一条 notes.saved 成功记录",
        source: "deterministic",
        rule: { check: "record_count", fact: "notes.saved", outcomes: ["succeeded"], min_count: 1 },
      },
    ],
    ...overrides,
  };
}

/** One of the person's own questions, answered from what `provider_id`'s action gave back when the work was done. */
function ownQuestion(sample_id: string, provider_id: string, project_id: string | null = null): EvaluationSampleInput {
  return {
    sample_id, version: 1, title: "读笔记", purpose: "own", work_mode: "assistant", project_id, initial_intent: "读一下笔记", query: {}, origin: { kind: "written" },
    task: { turns: ["读一下笔记"], capabilities: [{ capability_id: "notes.read", provider_id, provider_title: "笔记", title: "读笔记", description: "读笔记", effect: "read",
      input_schema: { type: "object", properties: {} }, answers: [{ output: { text: "周五交稿" } }] }] },
    expectations: [{ expectation_id: "answer", stage: "delivery", description: "说出交稿日", source: "evaluator",
      rule: { evaluator_id: sample_id, evaluator_version: "1", rubric: "交稿日", points: [{ point_id: "p0", requirement: "周五" }] } }],
  };
}

function setupHarness(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "sec-eval-"));
  const observation = createHostObservation(directory);
  let cancelBeforeEffectCapability: string | null = null;
  let cancelBeforeEffectOnCall = 0;
  let cancelBeforeEffectCalls = 0;
  let beforeEffectAction: (() => void) | null = null;
  let beforeEffectHoldCounts: number[] = [];
  // the Host's permission service as it answers inside one space (113 P 0a PW-6)
  const service = typedActionClient(new ActionService(undefined, {
    pluginPermits: permitsInOneSpace,
    observed: (caller, action, value) => observation.observed(caller, action, value),
    beforeEffect: (_caller, reference) => {
      if (cancelBeforeEffectCapability !== null && reference.capability_id === cancelBeforeEffectCapability) {
        cancelBeforeEffectCalls += 1;
        beforeEffectHoldCounts.push(observed(observation.layer, db =>
          Number((db.prepare("SELECT COUNT(*) AS n FROM evaluation_holds").get() as { n: number }).n))?.value ?? -1);
        if (cancelBeforeEffectOnCall === 0 || cancelBeforeEffectCalls === cancelBeforeEffectOnCall) {
          if (beforeEffectAction) {
            beforeEffectAction();
            return;
          }
          throw new ActionError("actions.cancelled", `并发操作在落库前已取消：${reference.capability_id}`, { text_key: "" });
        }
      }
    },
  }));
  service.registerProvider(observation.provider);
  const evaluation = new EvaluationService({
    home: directory,
    clientFor: () => service,
    runInReplayScope: (fn, replayId) => withObservationSource("replay", fn, replayId),
  });
  service.registerProvider(evaluation.provider());
  t.after(() => {
    evaluation.close();
    observation.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    directory,
    service,
    observation,
    evaluation,
    setCancelBeforeEffect: (capabilityId: string | null, onCall = 0, action: (() => void) | null = null) => {
      cancelBeforeEffectCapability = capabilityId;
      cancelBeforeEffectOnCall = onCall;
      cancelBeforeEffectCalls = 0;
      beforeEffectAction = action;
      beforeEffectHoldCounts = [];
    },
    beforeEffectHoldCounts: () => [...beforeEffectHoldCounts],
  };
}

test("S-evaluation-isolation 1: evaluation actions refuse non-person and delegated callers", async (t) => {
  const { service } = setupHarness(t);
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    const caller = person({ audience, principal: simulatedPrincipal(audience), actor_id: `rt:${audience}` });
    const visible = (await service.discover(caller)).filter((v) => v.provider.provider_id === EVALUATION_PROVIDER_ID);
    assert.deepEqual(visible, [], `${audience} must not discover evaluation actions`);
    await assert.rejects(
      service.invoke(caller, evaluationActions.samplesList, {}),
      { code: "actions.forbidden" },
      `${audience} must be refused`,
    );
  }
  const delegated = person({ delegated_by: "6079ae78-aa2e-4339-8c0a-da40e1ab87e0" });
  await assert.rejects(
    service.invoke(delegated, evaluationActions.samplesPut, sampleFixture()),
    refused("evaluation.forbidden"),
  );
  await assert.rejects(
    service.invoke(delegated, evaluationActions.metricsSummarize, { purpose: "validation" }),
    refused("evaluation.forbidden"),
  );
});

test("S-evaluation-isolation 7: rounds of questions and drafts from work refuse non-person and delegated callers", async (t) => {
  const { service } = setupHarness(t);
  const calls = [
    [evaluationActions.roundsStart, { scope: { kind: "all" } }], [evaluationActions.roundsList, {}], [evaluationActions.roundsGet, { round_id: "r" }],
    [evaluationActions.roundsStop, { round_id: "r" }], [evaluationActions.roundsResume, { round_id: "r" }], [evaluationActions.samplesDraft, { project_id: "p1", run_id: "run" }],
  ] as const;
  for (const audience of ["agent", "mcp", "workflow", "plugin"] as const) {
    const caller = person({ audience, principal: simulatedPrincipal(audience), actor_id: `rt:${audience}` });
    const offered = new Set((await service.discover(caller)).map(view => view.capability_id));
    for (const [action, input] of calls) {
      assert.equal(offered.has(action.capability_id), false, `${audience} must not see ${action.capability_id}`);
      // The kernel's own refusal: the action is never offered to this caller, so the handler is never reached.
      await assert.rejects(service.invoke(caller, action as never, input as never), refused("actions.forbidden"), `${audience} ${action.capability_id}`);
    }
  }
  const delegated = person({ delegated_by: "6079ae78-aa2e-4339-8c0a-da40e1ab87e0" });
  for (const [action, input] of calls) await assert.rejects(service.invoke(delegated, action as never, input as never), refused("evaluation.forbidden"), action.capability_id);
  const bypasses: ReadonlyArray<readonly [string, Partial<ActionCallContext>]> = [
    ["judgment_use", { judgment_use: { use_id: "s1" } } as Partial<ActionCallContext>],
    ["system principal", { principal: { kind: "system", subsystem: "scheduler" } } as unknown as Partial<ActionCallContext>],
    ["plugin principal", { principal: { kind: "plugin", plugin_uuid: "6079ae78-aa2e-4339-8c0a-da40e1ab87e0" } } as Partial<ActionCallContext>],
    ["host_plugin", { host_plugin: { plugin_id: "p", install_id: "i", actor_id: "local", project_id: null } as never }],
    ["calling_plugin_uuid", { calling_plugin_uuid: "6079ae78-aa2e-4339-8c0a-da40e1ab87e0" }],
  ];
  for (const [label, fields] of bypasses) {
    await assert.rejects(service.invoke(person(fields), evaluationActions.samplesList, {}), refused("evaluation.forbidden"), label);
  }
});

test("S-observation-records 13: a question drafted from work records is read only through the evaluation use", async (t) => {
  const { service } = setupHarness(t);
  await service.invoke(person(), observationActions.settingsSet, { uses: { evaluation: false } });
  await assert.rejects(service.invoke(person(), evaluationActions.samplesDraft, { project_id: "p1", run_id: "run" }), refused("observation.use_disabled"));
});

test("S-observation-records 13: clearing a plugin's data deletes the questions holding what its actions gave back, with their runs", async (t) => {
  const { service, directory } = setupHarness(t);
  await service.invoke(person(), evaluationActions.samplesPut, ownQuestion("own-notes", "notes-plugin"));
  await service.invoke(person(), evaluationActions.samplesPut, ownQuestion("own-other", "other-plugin"));
  await service.invoke(person(), evaluationActions.samplesPut, ownQuestion("own-elsewhere", "notes-plugin", "project-b"));
  // A project-level installation in project A: its own questions and the ones kept outside any project go, project B's stay.
  observationPluginDataCleared(directory, { plugin_id: "notes-plugin", install_id: "install-notes", execution: "host" } as never, "project-a");
  const left = await service.invoke(person(), evaluationActions.samplesList, { purpose: "own" }) as EvaluationSampleListOutput;
  assert.deepEqual(left.samples.map(sample => sample.sample_id).sort(), ["own-elsewhere", "own-other"]);
  observationPluginDataCleared(directory, { plugin_id: "notes-plugin", install_id: "install-notes", execution: "host" } as never);
  const after = await service.invoke(person(), evaluationActions.samplesList, { purpose: "own" }) as EvaluationSampleListOutput;
  assert.deepEqual(after.samples.map(sample => sample.sample_id), ["own-other"]);
});

test("S-evaluation-isolation 2: frozen sample versions refuse any spec or pinned_record_ids mutation without corrupting existing holds", async (t) => {
  const { service, observation } = setupHarness(t);
  await service.invoke(pluginCaller("notes"), observationActions.report, {
    facts: [
      { fact: "notes.saved", outcome: "succeeded" },
      { fact: "notes.other_saved", outcome: "succeeded" },
    ],
  });
  observation.layer.flush();
  const queriedNotes = await service.invoke(person(), observationActions.recordsQuery, {
    all_projects: true,
    fact: "notes.saved",
  });
  const queriedOther = await service.invoke(person(), observationActions.recordsQuery, {
    all_projects: true,
    fact: "notes.other_saved",
  });
  const recA = queriedNotes.records[0]!.record_id;
  const recB = queriedOther.records[0]!.record_id;

  const frozenInput = sampleFixture({ hold_records: true, pinned_record_ids: [recA] });
  const first = await service.invoke(person(), evaluationActions.samplesPut, frozenInput);
  assert.equal(first.created, true);
  assert.equal(first.sample.held_record_count, 1);

  const idempotent = await service.invoke(person(), evaluationActions.samplesPut, frozenInput);
  assert.equal(idempotent.created, false);
  assert.equal(idempotent.sample.frozen_digest, first.sample.frozen_digest);

  await assert.rejects(
    service.invoke(
      person(),
      evaluationActions.samplesPut,
      sampleFixture({
        initial_intent: "偷偷修改后的意图但没升版本号",
        hold_records: true,
        query: { all_projects: true, fact: "notes.other_saved" },
        pinned_record_ids: [recB],
      }),
    ),
    refused("evaluation.sample_version_immutable"),
  );
  await assert.rejects(
    service.invoke(
      person(),
      evaluationActions.samplesPut,
      sampleFixture({ hold_records: true, pinned_record_ids: [recB] }),
    ),
    refused("evaluation.sample_version_immutable"),
  );

  // Verify the original hold in observation.db was NOT overwritten by either rejected mutation attempt.
  const holdsAfterRejected = await service.invoke(person(), observationActions.holdsList, {});
  assert.equal(holdsAfterRejected.holds.length, 1);
  assert.deepEqual(holdsAfterRejected.holds[0]?.record_ids, [recA]);

  const bumped = await service.invoke(
    person(),
    evaluationActions.samplesPut,
    sampleFixture({ version: 2, initial_intent: "升到版本 2 后更新意图", hold_records: true, pinned_record_ids: [recB] }),
  );
  assert.equal(bumped.created, true);
  assert.equal(bumped.sample.version, 2);
});

test("S-evaluation-isolation 3: isolated replay blocks external side-effect actions and isolates replay records from real work", async (t) => {
  const { service, evaluation, observation } = setupHarness(t);
  let externalSentCount = 0;
  let localSavedCount = 0;

  const externalSendDef: ActionDefinition<{ readonly to: string }, { readonly ok: boolean }> = {
    capability_id: "connectors.gmail.send",
    operation: "command",
    action: {
      title: "发送外部邮件",
      description: "测试用外部发送动作",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: ["connector.write"],
      subject_kinds: [],
      input_schema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] },
      output_schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
    },
  };
  const localSaveDef: ActionDefinition<{ readonly text: string }, { readonly ok: boolean }> = {
    capability_id: "notes.local.save",
    operation: "command",
    action: {
      title: "保存本地笔记",
      description: "测试用本地写动作",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      output_schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
    },
  };

  // Named and permissioned like a local write; only its declared effect says it sends out (113 W1-d).
  const declaredSendDef: ActionDefinition<{ readonly to: string }, { readonly ok: boolean }> = {
    ...externalSendDef,
    capability_id: "outbox.deliver",
    action: { ...externalSendDef.action, title: "投递", description: "测试用：只靠效果声明外发", effect: "external_send", permissions: [] },
  };

  const boundDeclared = defineAction(declaredSendDef, async () => {
    externalSentCount += 1;
    return { ok: true };
  });
  const boundExternal = defineAction(externalSendDef, async () => {
    externalSentCount += 1;
    return { ok: true };
  });
  const boundLocal = defineAction(localSaveDef, async () => {
    localSavedCount += 1;
    await service.invoke(pluginCaller("notes"), observationActions.report, {
      facts: [{ fact: "notes.saved", outcome: "succeeded" }],
    });
    return { ok: true };
  });
  service.registerProvider({
    provider: { provider_id: "946f7b93-ebcd-4a64-8a78-9e133f649f84", title: "回放目标", kind: "system" },
    definitions: [boundExternal.definition, boundLocal.definition, boundDeclared.definition],
    handlers: [boundExternal.handler, boundLocal.handler, boundDeclared.handler],
  });

  await service.invoke(
    person(),
    evaluationActions.samplesPut,
    sampleFixture({
      sample_id: "replay-sample",
      query: { all_projects: true, fact: "notes.saved" },
      expectations: [
        {
          expectation_id: "exp-replay-source",
          stage: "execution",
          description: "回放记录必须标记为 replay",
          source: "deterministic",
          rule: { check: "source_isolation", source_classes: ["replay"] },
        },
      ],
    }),
  );

  evaluation.registerReplayScenario("replay-blocks-uncaught", async ({ caller, client }) => {
    await client.invoke(caller, externalSendDef, { to: "outside@example.com" });
  });
  await assert.rejects(
    service.invoke(person(), evaluationActions.runsExecute, {
      sample_id: "replay-sample",
      execution_kind: "isolated_replay",
      replay_scenario_id: "replay-blocks-uncaught",
    }),
    refused("evaluation.replay_external_effect_blocked"),
  );
  assert.equal(externalSentCount, 0);

  evaluation.registerReplayScenario("replay-guarded", async ({ caller, client }) => {
    await assert.rejects(
      client.invoke(caller, externalSendDef, { to: "outside@example.com" }),
      refused("evaluation.replay_external_effect_blocked"),
    );
    await assert.rejects(
      client.invoke(caller, declaredSendDef, { to: "outside@example.com" }),
      refused("evaluation.replay_external_effect_blocked"),
    );
    await assert.rejects(
      client.invoke(caller, { capability_id: "undeclared.mystery.write" }, {}),
      refused("evaluation.replay_external_effect_blocked"),
    );
    await client.invoke(caller, localSaveDef, { text: "仅在隔离回放中写入" });
  });

  const run = await service.invoke(person(), evaluationActions.runsExecute, {
    sample_id: "replay-sample",
    execution_kind: "isolated_replay",
    replay_scenario_id: "replay-guarded",
  });
  assert.equal(externalSentCount, 0);
  assert.equal(localSavedCount, 1);
  assert.equal(run.effective_verdict, "passed");
  assert.equal(run.replay?.source_class, "replay");
  assert.deepEqual(run.replay?.blocked_external_effects.map(blocked => blocked.capability_id), ["connectors.gmail.send", "outbox.deliver", "undeclared.mystery.write"]);
  assert.ok((run.replay?.replay_record_ids.length ?? 0) >= 1);

  observation.layer.flush();
  const assistantWorkQuery = await service.invoke(person(), observationActions.recordsQuery, {
    use: "assistant",
    all_projects: true,
    fact: "notes.saved",
  });
  assert.equal(assistantWorkQuery.records.length, 0, "replay records must never leak into assistant real-work queries (OCL-13, EC-18)");

  const realLookbackQuery = await service.invoke(person(), observationActions.recordsQuery, {
    use: "lookback",
    include_simulated: false,
    all_projects: true,
    fact: "notes.saved",
  });
  assert.equal(realLookbackQuery.records.length, 0, "replay records are excluded from real-work lookback queries");

  const realAuditRun = await service.invoke(person(), evaluationActions.runsExecute, {
    sample_id: "replay-sample",
    execution_kind: "evidence_audit",
  });
  assert.equal(realAuditRun.effective_verdict, "unknown", "real-work evidence_audit must never count replay records as real work");
  assert.equal(realAuditRun.unknown_reasons.includes("no_matching_records"), true);
});

test("S-evaluation-isolation 4: disabling observation evaluation use immediately refuses evaluation runs and sample holds", async (t) => {
  const { service, observation } = setupHarness(t);
  await service.invoke(pluginCaller("notes"), observationActions.report, {
    facts: [{ fact: "notes.saved", outcome: "succeeded" }],
  });
  observation.layer.flush();

  await service.invoke(person(), evaluationActions.samplesPut, sampleFixture());
  await service.invoke(person(), evaluationActions.samplesPut, ownQuestion("own-sec", "notes-plugin"));
  await service.invoke(person(), observationActions.settingsSet, { uses: { evaluation: false } });

  await assert.rejects(
    service.invoke(person(), evaluationActions.runsExecute, { sample_id: "sample-sec-1" }),
    refused("observation.use_disabled"),
  );
  // A question done in an environment of its own reads none of the person's records, and the switch still stops it.
  await assert.rejects(service.invoke(person(), evaluationActions.runsExecute, { sample_id: "own-sec" }), refused("observation.use_disabled"));
  await assert.rejects(service.invoke(person(), evaluationActions.roundsStart, { scope: { kind: "own" } }), refused("observation.use_disabled"));
  await assert.rejects(
    service.invoke(
      person(),
      evaluationActions.samplesPut,
      sampleFixture({ sample_id: "sample-sec-held", hold_records: true }),
    ),
    refused("observation.use_disabled"),
  );
});

test("S-evaluation-isolation 5: human reviews preserve automated verdicts and never mutate observation records or business tables", async (t) => {
  const { service, observation } = setupHarness(t);
  const businessRows = [{ id: "doc-1", body: "原始业务正文" }];
  await service.invoke(pluginCaller("notes"), observationActions.report, {
    facts: [
      {
        fact: "notes.saved",
        outcome: "succeeded",
        subjects: [{ kind: "note", id: "doc-1", version: 1 }],
        evidence: [{ role: "output", ref: { kind: "content", media_type: "text/plain", text: "原始快照文本" } }],
      },
    ],
  });
  observation.layer.flush();

  const beforeObs = await service.invoke(person(), observationActions.recordsQuery, {
    all_projects: true,
    fact: "notes.saved",
  });
  assert.equal(beforeObs.records.length, 1);

  await service.invoke(
    person(),
    evaluationActions.samplesPut,
    sampleFixture({
      sample_id: "human-review-sample",
      expectations: [
        {
          expectation_id: "exp-human",
          stage: "delivery",
          description: "需要人工核验交付质量",
          source: "human_reference",
          rule: { reference_id: "rubric.delivery", guidance: "检查表述是否失真" },
        },
      ],
    }),
  );

  const initialRun = await service.invoke(person(), evaluationActions.runsExecute, {
    sample_id: "human-review-sample",
  });
  assert.equal(initialRun.automated_verdict, "unknown");
  assert.equal(initialRun.effective_verdict, "unknown");
  assert.deepEqual(initialRun.unknown_reasons, ["awaiting_human_review"]);

  const reviewed = await service.invoke(person(), evaluationActions.reviewsRecord, {
    run_id: initialRun.run_id,
    expectation_id: "exp-human",
    verdict: "failed",
    stage: "delivery",
    rationale: "人工复查发现关键结论遗漏前提条件",
    cited_record_ids: [beforeObs.records[0]!.record_id],
  });
  assert.equal(reviewed.run.automated_verdict, "unknown", "automated_verdict must never be overwritten (PWA-52)");
  assert.equal(reviewed.run.effective_verdict, "failed");
  assert.equal(reviewed.run.verdict_source, "human_review");
  assert.deepEqual(reviewed.run.failed_stages, ["delivery"]);
  assert.equal(reviewed.run.expectation_results[0]?.automated_verdict, "unknown");
  assert.equal(reviewed.run.expectation_results[0]?.effective_verdict, "failed");

  // Multi-round reviews: overriding to passed and then back to unknown restores original automated unknown_reasons from immutable run_json.
  const approvedOverride = await service.invoke(person(), evaluationActions.reviewsRecord, {
    run_id: initialRun.run_id,
    verdict: "passed",
    rationale: "二审补充上下文后暂予通过",
  });
  assert.equal(approvedOverride.run.effective_verdict, "passed");
  assert.deepEqual(approvedOverride.run.failed_stages, []);
  assert.deepEqual(approvedOverride.run.unknown_reasons, []);

  const revertedToUnknown = await service.invoke(person(), evaluationActions.reviewsRecord, {
    run_id: initialRun.run_id,
    verdict: "unknown",
    rationale: "撤回二审结论，退回待复核并保留原始未知原因链",
  });
  assert.equal(revertedToUnknown.run.automated_verdict, "unknown");
  assert.equal(revertedToUnknown.run.effective_verdict, "unknown");
  assert.deepEqual(revertedToUnknown.run.unknown_reasons, ["awaiting_human_review"]);
  assert.equal(revertedToUnknown.run.human_reviews.length, 3);

  const afterObs = await service.invoke(person(), observationActions.recordsQuery, {
    all_projects: true,
    fact: "notes.saved",
  });
  assert.deepEqual(afterObs.records, beforeObs.records, "observation records must remain completely untouched (OCL-17)");
  assert.deepEqual(businessRows, [{ id: "doc-1", body: "原始业务正文" }]);
});

test("S-evaluation-isolation 6: cancelled or revoked beforeEffect calls write zero evaluation samples, holds, runs or reviews", async (t) => {
  const { service, observation, setCancelBeforeEffect } = setupHarness(t);
  await service.invoke(pluginCaller("notes"), observationActions.report, {
    facts: [{ fact: "notes.saved", outcome: "succeeded" }],
  });
  observation.layer.flush();

  // 1. Pre-aborted signal writes nothing.
  const controller = new AbortController();
  controller.abort(new ActionError("actions.cancelled", "调用已取消", { text_key: "" }));
  const cancelledCaller = person({ signal: controller.signal });

  await assert.rejects(
    service.invoke(cancelledCaller, evaluationActions.samplesPut, sampleFixture({ sample_id: "aborted-sample", hold_records: true })),
    refused("actions.cancelled"),
  );
  assert.deepEqual((await service.invoke(person(), evaluationActions.samplesList, {})).samples, []);
  assert.deepEqual((await service.invoke(person(), observationActions.holdsList, {})).holds, []);

  // 2. Post-read `beforeEffect` cancellation on `samples.put` (with `hold_records: true`) writes zero samples AND zero observation holds.
  setCancelBeforeEffect("evaluation.samples.put");
  await assert.rejects(
    service.invoke(person(), evaluationActions.samplesPut, sampleFixture({ sample_id: "before-effect-sample", hold_records: true })),
    refused("actions.cancelled"),
  );
  setCancelBeforeEffect(null);
  assert.deepEqual((await service.invoke(person(), evaluationActions.samplesList, {})).samples, []);
  assert.deepEqual((await service.invoke(person(), observationActions.holdsList, {})).holds, []);

  // 3. Post-read `beforeEffect` cancellation on `runs.execute` (with `hold_records: true`) writes zero runs AND zero observation holds.
  await service.invoke(person(), evaluationActions.samplesPut, sampleFixture({ sample_id: "kept-sample" }));
  setCancelBeforeEffect("evaluation.runs.execute");
  await assert.rejects(
    service.invoke(person(), evaluationActions.runsExecute, { sample_id: "kept-sample", hold_records: true }),
    refused("actions.cancelled"),
  );
  setCancelBeforeEffect(null);
  assert.deepEqual((await service.invoke(person(), evaluationActions.runsList, { sample_id: "kept-sample" })).runs, []);
  assert.deepEqual((await service.invoke(person(), observationActions.holdsList, {})).holds, []);

  // 4. `beforeEffect` cancellation on `reviews.record` writes zero reviews.
  const validRun = await service.invoke(person(), evaluationActions.runsExecute, { sample_id: "kept-sample" });
  setCancelBeforeEffect("evaluation.reviews.record");
  await assert.rejects(
    service.invoke(person(), evaluationActions.reviewsRecord, {
      run_id: validRun.run_id,
      verdict: "failed",
      rationale: "被取消的复查不应写入",
    }),
    refused("actions.cancelled"),
  );
  setCancelBeforeEffect(null);
  const reread = await service.invoke(person(), evaluationActions.runsGet, { run_id: validRun.run_id });
  assert.deepEqual(reread.human_reviews, []);
  assert.equal(reread.verdict_source, "automated");
});

test("S-evaluation-isolation 6: late cancellation after the nested hold write leaves no evaluation hold", async (t) => {
  const fx = setupHarness(t);
  await fx.service.invoke(pluginCaller("notes"), observationActions.report, {
    facts: [{ fact: "notes.saved", outcome: "succeeded" }],
  });
  fx.observation.layer.flush();

  // 1. Pre-hold check, nested holds.put entry authority check, then post-await beforeEffect inside handleHoldsPut:
  // cancelling on the third check stops before the nested hold is written.
  fx.setCancelBeforeEffect("evaluation.samples.put", 3);
  await assert.rejects(
    fx.service.invoke(person(), evaluationActions.samplesPut, sampleFixture({ sample_id: "mid-hold-cancel-sample", hold_records: true })),
    refused("actions.cancelled"),
  );
  assert.equal(fx.beforeEffectHoldCounts()[2], 0, "the hold was refused before writing on nested handleHoldsPut beforeEffect");
  fx.setCancelBeforeEffect(null);
  assert.deepEqual((await fx.service.invoke(person(), evaluationActions.samplesList, {}) as { samples: readonly unknown[] }).samples, []);
  assert.deepEqual((await fx.service.invoke(person(), observationActions.holdsList, {}) as { holds: readonly unknown[] }).holds, []);

  // 2. Late cancellation on the fourth check fires after the nested hold commits; compensation must remove the hold.
  fx.setCancelBeforeEffect("evaluation.samples.put", 4);
  await assert.rejects(
    fx.service.invoke(person(), evaluationActions.samplesPut, sampleFixture({ sample_id: "late-cancel-sample", hold_records: true })),
    refused("actions.cancelled"),
  );
  assert.equal(fx.beforeEffectHoldCounts()[3], 1, "the hold was committed before the late cancellation");
  fx.setCancelBeforeEffect(null);
  assert.deepEqual((await fx.service.invoke(person(), evaluationActions.samplesList, {}) as { samples: readonly unknown[] }).samples, []);
  assert.deepEqual((await fx.service.invoke(person(), observationActions.holdsList, {}) as { holds: readonly unknown[] }).holds, []);

  await fx.service.invoke(person(), evaluationActions.samplesPut, sampleFixture({ sample_id: "late-cancel-run", hold_records: false }));
  fx.setCancelBeforeEffect("evaluation.runs.execute", 4);
  await assert.rejects(
    fx.service.invoke(person(), evaluationActions.runsExecute, { sample_id: "late-cancel-run", hold_records: true }),
    refused("actions.cancelled"),
  );
  assert.equal(fx.beforeEffectHoldCounts()[3], 1, "the run's hold was committed before the late cancellation");
  fx.setCancelBeforeEffect(null);
  assert.deepEqual((await fx.service.invoke(person(), evaluationActions.runsList, { sample_id: "late-cancel-run" })).runs, []);
  assert.deepEqual((await fx.service.invoke(person(), observationActions.holdsList, {})).holds, []);

  // Re-putting an already held sample and failing after the hold write must restore, not delete, the earlier retention.
  const existingHeld = sampleFixture({ sample_id: "existing-held", hold_records: true });
  await fx.service.invoke(person(), evaluationActions.samplesPut, existingHeld);
  const before = await fx.service.invoke(person(), observationActions.holdsList, { sample_id: "existing-held@1" });
  assert.equal(before.holds.length, 1);
  fx.setCancelBeforeEffect("evaluation.samples.put", 4);
  await assert.rejects(
    fx.service.invoke(person(), evaluationActions.samplesPut, existingHeld),
    refused("actions.cancelled"),
  );
  assert.equal(fx.beforeEffectHoldCounts()[3], 1, "the existing hold remained committed before the late cancellation");
  fx.setCancelBeforeEffect(null);
  const after = await fx.service.invoke(person(), observationActions.holdsList, { sample_id: "existing-held@1" });
  assert.equal(after.holds.length, 1, "an idempotent failed put keeps the existing hold");

  // 3. Real AbortController.abort() after the nested hold write must still cleanly roll back the newly created hold.
  const abortController = new AbortController();
  fx.setCancelBeforeEffect("evaluation.samples.put", 4, () => abortController.abort(new ActionError("actions.cancelled", "实时信号已取消", { text_key: "" })));
  await assert.rejects(
    fx.service.invoke(
      person({ signal: abortController.signal }),
      evaluationActions.samplesPut,
      sampleFixture({ sample_id: "real-abort-rollback", hold_records: true }),
    ),
    refused("actions.cancelled"),
  );
  assert.equal(fx.beforeEffectHoldCounts()[3], 2, "the second hold was committed before the real AbortSignal aborted");
  fx.setCancelBeforeEffect(null);
  const rolledBack = await fx.service.invoke(person(), observationActions.holdsList, { sample_id: "real-abort-rollback@1" }) as { holds: readonly unknown[] };
  assert.deepEqual(rolledBack.holds, [], "real AbortController cancellation must roll back the newly written hold");
  const samplesAfterAbort = await fx.service.invoke(person(), evaluationActions.samplesList, {}) as { samples: readonly { sample_id: string }[] };
  assert.ok(!samplesAfterAbort.samples.some((sample) => sample.sample_id === "real-abort-rollback"), "aborted sample was not committed");
});

test("S-evaluation-isolation C-02: evaluation.samples.put redacts secrets in materials and capability answers while preserving task.turns verbatim", async (t) => {
  const { service, directory } = setupHarness(t);
  // Assemble synthetic token shapes at runtime so git history never contains literal credential shapes (`secrets:check`).
  const turnSecret = ["sk", "ant", "turnFixture1234567890abcdef"].join("-");
  const materialToken = ["ghp", "materialFixture1234567890abcdef"].join("_");
  const whenApiKey = ["sk", "proj", "whenFixture1234567890abcdef"].join("-");
  const whenQueryToken = ["ghp", "whenQueryFixture1234567890abcdef"].join("_");
  const outputBearer = ["fixture", "output", "bearer", "987654321"].join("-");
  const outputInlineToken = ["sk", "outputInlineFixture1234567890abcdef"].join("-");

  const rawInput: EvaluationSampleInput = {
    sample_id: "own-secret-redaction",
    version: 1,
    title: "含密钥材料的自出题",
    purpose: "own",
    work_mode: "assistant",
    initial_intent: "排查接口鉴权报错",
    query: {},
    origin: { kind: "written" },
    task: {
      turns: [`请帮我核对这条报错里的 ${turnSecret} 为什么失败`],
      materials: [
        { title: "日志片段", text: `Authorization: Bearer ${outputBearer}\nGITHUB_TOKEN=${materialToken}` },
      ],
      capabilities: [{
        capability_id: "api.fetch",
        provider_id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d11",
        provider_title: "外部接口",
        title: "拉取接口",
        description: "Fetch remote payload.",
        effect: "read",
        input_schema: { type: "object", properties: { api_key: { type: "string" }, query: { type: "string" } } },
        answers: [
          {
            when: { api_key: whenApiKey, query: `token=${whenQueryToken}` },
            output: { authorization: `Bearer ${outputBearer}`, body: `leaked ${outputInlineToken}` },
          },
          { failure_class: "unavailable" },
        ],
      }],
    },
    expectations: [{
      expectation_id: "answer",
      stage: "delivery",
      description: "指出鉴权问题",
      source: "evaluator",
      rule: { evaluator_id: "own-secret-redaction", evaluator_version: "1", rubric: "指出原因", points: [{ point_id: "p0", requirement: "鉴权失败" }] },
    }],
  };

  const first = await service.invoke(person(), evaluationActions.samplesPut, rawInput);
  assert.equal(first.created, true);
  // Decision 91: user's own words in task.turns stay 100% verbatim.
  assert.deepEqual(first.sample.task?.turns, rawInput.task!.turns);

  // Materials and capability answers must be redacted in both the returned sample and SQLite spec_json.
  const materialText = first.sample.task?.materials?.[0]?.text ?? "";
  assert.equal(materialText.includes(outputBearer), false);
  assert.equal(materialText.includes(materialToken), false);
  assert.match(materialText, /\[REDACTED/u);

  const firstAnswer = first.sample.task?.capabilities?.[0]?.answers?.[0];
  assert.equal(JSON.stringify(firstAnswer?.when).includes(whenApiKey), false);
  assert.equal(JSON.stringify(firstAnswer?.when).includes(whenQueryToken), false);
  assert.equal(JSON.stringify(firstAnswer?.output).includes(outputBearer), false);
  assert.equal(JSON.stringify(firstAnswer?.output).includes(outputInlineToken), false);
  assert.deepEqual(first.sample.task?.capabilities?.[0]?.answers?.[1], { failure_class: "unavailable" });

  const db = new DatabaseSync(join(directory, "observation", "observation.db"));
  try {
    const row = db.prepare("SELECT spec_json FROM evaluation_samples WHERE sample_id = ?").get("own-secret-redaction") as { spec_json: string };
    for (const secret of [materialToken, whenApiKey, whenQueryToken, outputBearer, outputInlineToken]) {
      assert.equal(row.spec_json.includes(secret), false, `spec_json must not persist plaintext secret: ${secret}`);
    }
    assert.equal(row.spec_json.includes(turnSecret), true, "task.turns must remain verbatim in storage (Decision 91)");
  } finally {
    db.close();
  }

  // Re-putting the original input or the already-redacted sample is idempotent with the same frozen_digest.
  const repeatRaw = await service.invoke(person(), evaluationActions.samplesPut, rawInput);
  assert.equal(repeatRaw.created, false);
  assert.equal(repeatRaw.sample.frozen_digest, first.sample.frozen_digest);

  const { frozen_digest: _d, hold_id: _h, held_record_count: _c, created_at: _t, ...redactedInput } = first.sample;
  const repeatRedacted = await service.invoke(person(), evaluationActions.samplesPut, redactedInput);
  assert.equal(repeatRedacted.created, false);
  assert.equal(repeatRedacted.sample.frozen_digest, first.sample.frozen_digest);
});

test("S-evaluation-isolation C-02: evaluation.samples.put redacts secrets in task.setup[].input and material.title while preserving task.turns verbatim", async (t) => {
  const { service, directory } = setupHarness(t);
  // Assemble synthetic token shapes at runtime so git history never contains literal credential shapes (`secrets:check`).
  const turnSecret = ["sk", "ant", "setupTurnFixture1234567890abcd"].join("-");
  const setupApiKey = ["sk", "proj", "setupKeyFixture1234567890abcd"].join("-");
  const setupNestedToken = ["ghp", "setupNestedFixture1234567890abcd"].join("_");
  const setupBearer = ["fixture", "setup", "bearer", "123456789"].join("-");
  const setupDoubleEncodedToken = ["sk", "setupDoubleFixture1234567890abcd"].join("-");
  const setupPasswordVal = ["fixture", "pass", "987654321"].join("-");
  const materialTitleToken = ["ghp", "materialTitleFixture1234567890abcd"].join("_");

  // 1. Setup-only task (materials & capabilities both absent — ensures no early-return bypass).
  const setupOnlyInput: EvaluationSampleInput = {
    sample_id: "own-setup-secret-redaction",
    version: 1,
    title: "仅含前置步骤的密钥脱敏样本",
    purpose: "own",
    work_mode: "assistant",
    initial_intent: "验证前置步骤输入脱敏",
    query: {},
    origin: { kind: "written" },
    task: {
      turns: [`请检查 ${turnSecret} 对应的初始化数据`],
      setup: [{
        capability_id: "notes.create",
        provider_id: "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d11",
        input: {
          title: "初始记录",
          api_key: setupApiKey,
          headers: { authorization: `Bearer ${setupBearer}` },
          items: [{ note: `leaked ${setupNestedToken}` }],
          payload: JSON.stringify({ password: setupPasswordVal, token: setupDoubleEncodedToken }),
        },
      }],
    },
    expectations: [{
      expectation_id: "answer",
      stage: "delivery",
      description: "确认结果",
      source: "evaluator",
      rule: { evaluator_id: "own-setup-secret-redaction", evaluator_version: "1", rubric: "核对结果", points: [{ point_id: "p0", requirement: "完成" }] },
    }],
  };

  const first = await service.invoke(person(), evaluationActions.samplesPut, setupOnlyInput);
  assert.equal(first.created, true);
  // Decision 91: user's own words in task.turns stay verbatim.
  assert.deepEqual(first.sample.task?.turns, setupOnlyInput.task!.turns);

  const storedStepInput = first.sample.task?.setup?.[0]?.input;
  assert.ok(storedStepInput && typeof storedStepInput === "object" && !Array.isArray(storedStepInput));
  assert.equal(storedStepInput.title, "初始记录");
  assert.equal(storedStepInput.api_key, "[REDACTED]");
  assert.equal((storedStepInput.headers as { authorization?: string }).authorization, "[REDACTED]");
  const storedSetupJson = JSON.stringify(storedStepInput);
  for (const secret of [setupApiKey, setupNestedToken, setupBearer, setupDoubleEncodedToken, setupPasswordVal]) {
    assert.equal(storedSetupJson.includes(secret), false, `returned setup input must redact: ${secret}`);
  }
  assert.match(storedSetupJson, /\[REDACTED/u);

  // 2. Material title redaction (while preserving material body & task.turns).
  const titleSecretInput: EvaluationSampleInput = {
    sample_id: "own-material-title-redaction",
    version: 1,
    title: "含密钥标题的材料样本",
    purpose: "own",
    work_mode: "assistant",
    initial_intent: "验证材料标题脱敏",
    query: {},
    origin: { kind: "written" },
    task: {
      turns: [`查看材料 ${turnSecret}`],
      materials: [{ title: `凭据日志 ${materialTitleToken}`, text: "普通正文" }],
    },
    expectations: [{
      expectation_id: "answer",
      stage: "delivery",
      description: "确认结果",
      source: "evaluator",
      rule: { evaluator_id: "own-material-title-redaction", evaluator_version: "1", rubric: "核对结果", points: [{ point_id: "p0", requirement: "完成" }] },
    }],
  };
  const titleResult = await service.invoke(person(), evaluationActions.samplesPut, titleSecretInput);
  assert.equal(titleResult.created, true);
  assert.deepEqual(titleResult.sample.task?.turns, titleSecretInput.task!.turns);
  assert.equal(titleResult.sample.task?.materials?.[0]?.title.includes(materialTitleToken), false);
  assert.match(titleResult.sample.task?.materials?.[0]?.title ?? "", /\[REDACTED TOKEN\]/u);
  assert.equal(titleResult.sample.task?.materials?.[0]?.text, "普通正文");

  const db = new DatabaseSync(join(directory, "observation", "observation.db"));
  try {
    const setupRow = db.prepare("SELECT spec_json FROM evaluation_samples WHERE sample_id = ?").get("own-setup-secret-redaction") as { spec_json: string };
    for (const secret of [setupApiKey, setupNestedToken, setupBearer, setupDoubleEncodedToken, setupPasswordVal]) {
      assert.equal(setupRow.spec_json.includes(secret), false, `spec_json must not persist plaintext setup secret: ${secret}`);
    }
    assert.equal(setupRow.spec_json.includes(turnSecret), true, "task.turns must remain verbatim in storage (Decision 91)");

    const titleRow = db.prepare("SELECT spec_json FROM evaluation_samples WHERE sample_id = ?").get("own-material-title-redaction") as { spec_json: string };
    assert.equal(titleRow.spec_json.includes(materialTitleToken), false, "spec_json must not persist plaintext secret in material.title");
    assert.equal(titleRow.spec_json.includes(turnSecret), true, "task.turns must remain verbatim in storage (Decision 91)");
  } finally {
    db.close();
  }

  // Re-putting the raw or already-redacted setup sample stays idempotent with the same frozen_digest.
  const repeatRaw = await service.invoke(person(), evaluationActions.samplesPut, setupOnlyInput);
  assert.equal(repeatRaw.created, false);
  assert.equal(repeatRaw.sample.frozen_digest, first.sample.frozen_digest);

  const { frozen_digest: _sd, hold_id: _sh, held_record_count: _sc, created_at: _st, ...redactedSetupInput } = first.sample;
  const repeatRedacted = await service.invoke(person(), evaluationActions.samplesPut, redactedSetupInput);
  assert.equal(repeatRedacted.created, false);
  assert.equal(repeatRedacted.sample.frozen_digest, first.sample.frozen_digest);
});

test("S-evaluation-isolation C-09: rounds.start and rounds.resume re-check beforeEffect and AbortSignal after async model resolution before writing or launching work", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sec-eval-rounds-c09-"));
  const observation = createHostObservation(directory);
  let beforeEffectCalls = 0;
  let cancelAfterResolve = false;
  let resolveHook: (() => void) | null = null;
  let benchDoCalls = 0;
  let holdDo: PromiseWithResolvers<void> | undefined;
  let enteredDo: PromiseWithResolvers<void> | undefined;

  const service = typedActionClient(new ActionService(undefined, {
    pluginPermits: permitsInOneSpace,
    observed: (caller, action, value) => observation.observed(caller, action, value),
    beforeEffect: (_caller, reference) => {
      if (reference.capability_id === "evaluation.rounds.start" || reference.capability_id === "evaluation.rounds.resume") {
        beforeEffectCalls += 1;
        if (cancelAfterResolve && beforeEffectCalls >= 3) {
          throw new ActionError("actions.cancelled", `Post-await revocation on ${reference.capability_id}`, { text_key: "" });
        }
      }
    },
  }));
  service.registerProvider(observation.provider);
  const bench: EvaluationBench = {
    resolveModel: async choice => {
      await Promise.resolve();
      resolveHook?.();
      return { provider_id: choice?.provider_id ?? "fixture", model_id: choice?.model_id ?? "m1", provider_name: "Fixture" };
    },
    do: async ({ signal }) => {
      benchDoCalls += 1;
      enteredDo?.resolve();
      if (holdDo) {
        signal?.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          holdDo!.promise.then(resolve);
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return {
        work: {
          records: [],
          evidence: new Map(),
          coverage: {
            recording: { state: "recording", complete_since: null, earliest_record_at: null },
            entries: [],
            gaps: [],
            versions: [],
            activity_summary: { has_records: false, total_records: 0, has_gaps: false },
          },
        },
        model: { provider_id: "fixture", model_id: "m1" },
        answer: { reply: "ok", ended: "finished", board: [] },
      };
    },
  };
  const evaluation = new EvaluationService({
    home: directory,
    clientFor: () => service,
    bench: () => bench,
    person: async signal => person({ signal }),
  });
  service.registerProvider(evaluation.provider());
  t.after(async () => {
    await evaluation.close();
    observation.close();
    rmSync(directory, { recursive: true, force: true });
  });

  // 1. rounds.start revoked via post-await beforeEffect after bench.resolveModel writes zero rounds, zero shipped samples, and launches zero work.
  beforeEffectCalls = 0;
  cancelAfterResolve = true;
  await assert.rejects(
    service.invoke(person(), evaluationActions.roundsStart, { scope: { kind: "set", set_id: "tool" } }),
    refused("actions.cancelled"),
  );
  assert.equal(benchDoCalls, 0);
  assert.deepEqual((await service.invoke(person(), evaluationActions.roundsList, {})).rounds, []);
  assert.deepEqual((await service.invoke(person(), evaluationActions.samplesList, {})).samples, []);

  // 2. rounds.start aborted via AbortSignal during bench.resolveModel writes zero rounds and launches zero work.
  cancelAfterResolve = false;
  beforeEffectCalls = 0;
  const controller = new AbortController();
  resolveHook = () => controller.abort(new ActionError("actions.cancelled", "Aborted during resolveModel", { text_key: "" }));
  await assert.rejects(
    service.invoke(person({ signal: controller.signal }), evaluationActions.roundsStart, { scope: { kind: "set", set_id: "tool" } }),
    refused("actions.cancelled"),
  );
  resolveHook = null;
  assert.equal(benchDoCalls, 0);
  assert.deepEqual((await service.invoke(person(), evaluationActions.roundsList, {})).rounds, []);

  // 3. rounds.resume revoked via post-await beforeEffect after bench.resolveModel keeps the stopped round stopped and launches zero new work.
  await service.invoke(person(), evaluationActions.samplesPut, ownQuestion("own-c09", "notes-plugin"));
  holdDo = Promise.withResolvers<void>();
  enteredDo = Promise.withResolvers<void>();
  const started = await service.invoke(person(), evaluationActions.roundsStart, { scope: { kind: "own" } }) as EvaluationRoundView;
  await enteredDo.promise;
  const stopped = await service.invoke(person(), evaluationActions.roundsStop, { round_id: started.round_id }) as EvaluationRoundView;
  assert.equal(stopped.state, "stopped");
  holdDo.resolve();
  holdDo = undefined;
  enteredDo = undefined;
  const callsBeforeResume = benchDoCalls;

  beforeEffectCalls = 0;
  cancelAfterResolve = true;
  await assert.rejects(
    service.invoke(person(), evaluationActions.roundsResume, { round_id: started.round_id }),
    refused("actions.cancelled"),
  );
  cancelAfterResolve = false;
  const afterRefusedResume = await service.invoke(person(), evaluationActions.roundsGet, { round_id: started.round_id });
  assert.equal(afterRefusedResume.round.state, "stopped", "refused resume must not flip stored round state back to running");
  assert.equal(benchDoCalls, callsBeforeResume, "refused resume must not launch child work");
});

test("S-observation-records 13: forgetPluginQuestions skips corrupt spec_json rows and still deletes valid plugin questions", async (t) => {
  const { service, directory } = setupHarness(t);
  await service.invoke(person(), evaluationActions.samplesPut, ownQuestion("own-corrupt", "other-plugin"));
  await service.invoke(person(), evaluationActions.samplesPut, ownQuestion("own-victim", "notes-plugin"));
  await service.invoke(person(), evaluationActions.samplesPut, ownQuestion("own-keep", "other-plugin"));

  const db = new DatabaseSync(join(directory, "observation", "observation.db"));
  try {
    db.prepare("UPDATE evaluation_samples SET spec_json = ? WHERE sample_id = ?").run("{not-valid-json", "own-corrupt");
  } finally {
    db.close();
  }

  assert.doesNotThrow(() => {
    observationPluginDataCleared(directory, { plugin_id: "notes-plugin", install_id: "install-notes", execution: "host" } as never);
  });
  const remaining = await service.invoke(person(), evaluationActions.samplesList, { purpose: "own" }) as EvaluationSampleListOutput;
  assert.deepEqual(remaining.samples.map(sample => sample.sample_id), ["own-keep"]);
  assert.equal(remaining.unreadable_rows, 1);
});

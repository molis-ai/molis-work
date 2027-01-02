import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host/testing";
import { goalsActions, goalsManifest, GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { goalEntryActions, goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { managementCaller, managementGoals } from "./goal-management-caller.js";
import { goalApplicationOf, hostEventDecisionAuthority } from "./fixtures/goal-application.js";
import { callerPlugin, projectPluginCaller, type CallerPlugin } from "./fixtures/plugin-callers.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/** Creates a catalog project enabling only Goals, avoiding booting all 65 shipped plugins. */
async function createGoalsOnlyProject(home: string, displayName: string) {
  const project = await withCatalog({ homeDirectory: home }, async c => {
    const created = await c.createProject({ display_name: displayName, actor_id: "user" });
    c.addProjectPlugin({ project_id: created.project_id, plugin_id: GOALS_PLUGIN_ID, actor_id: "user" });
    return created;
  });
  await recordProjectEnabledConsentAtHome(home, project.project_id, [GOALS_PLUGIN_ID]);
  return project;
}

// RAC-343, RAC-344: the platform's entries take Goals' descriptors from contracts, and Goals declares those very objects, not a copy of them.
test("RAC-344 Goals declares the descriptors contracts publish for the platform's entries", () => {
  const declared: Record<string, ActionDefinition> = goalsActions;
  // An action that writes through a platform service (the reminder it opens) adds the permission that service asks of its caller and
  // runs concurrent (`usingServices`); everything else of it is the contract's descriptor.
  const withoutServices = (definition: ActionDefinition) => { const { permissions: _permissions, scheduling: _scheduling, ...action } = definition.action; return { ...definition, action }; };
  for (const [key, definition] of Object.entries(goalEntryActions) as Array<[string, ActionDefinition]>) {
    if (declared[key] === definition) continue;
    assert.deepEqual(withoutServices(declared[key]!), withoutServices(definition), key);
    assert.ok(definition.action.permissions.every(permission => declared[key]!.action.permissions.includes(permission)), `${key} keeps the contract's permissions`);
  }
  const shared = { list: "list", state: "state", contract: "contract", progress: "progress", receipt: "progressReceipt" } as const;
  for (const [key, name] of Object.entries(shared)) assert.equal(declared[name], goalPluginActions[key as keyof typeof shared], key);
});

test("Goals work actions keep atomic reports, original receipts, user authority, and completion rules", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-command-actions-"));
  const project = await createGoalsOnlyProject(home, "Commands");
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  let denied: string | undefined;
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: (_caller, view) => view.capability_id === denied
    ? { available: false, code: "actions.plugin_disabled", reason: "操作停用" } : { available: true } });
  host.configurePersonalPlanning(home, withCatalog);
  const actor_id = "runtime:commands:session", actor_kind = "runtime" as const, project_id = project.project_id, goal_id = "COMMAND-GOAL";
  const actions = bindActionClient(host.actionClient(ref), () => ({ actor_id: "runtime:commands", audit_actor_id: actor_id,
    audience: "agent", principal: { kind: "assistant" }, project_id: project.project_id, permissions: ["goals:read", "goals:write"] }));
  const management = managementGoals(host.actionClient(ref), project_id);
  const state = () => actions.invoke(goalsActions.state, { goal_id });
  try {
    await actions.invoke(goalsActions.create, { goal_id, title: "实际工作闭环", outcome: "保留用户验收", idempotency_key: "create",
      requirements: [{ requirement_id: "human", statement: "用户接受结果", human_decision_required: true }] });
    const configure = { goal_id, idempotency_key: "config", types: [{ type_id: "work", version: 1, name: "交付",
      purpose: "保留事实", fields: [{ field_id: "body", name: "正文", purpose: "原文", format: "longtext" as const, required: true }] }],
      requirement_bindings: [{ type_id: "work", requirement_id: "human" }] };
    const nextEdit = { ...configure, idempotency_key: "stale-config", expected_version: (await state()).config.version,
      types: configure.types.map(type => ({ ...type, version: 2, name: "交付记录" })) };
    const oldConfig = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.configure({ ...configure, project_id, actor_id, actor_kind }));
    assert.deepEqual(await actions.invoke(goalsActions.configure, configure), { ...JSON.parse(JSON.stringify(oldConfig)), replayed: true });
    assert.ok(nextEdit.expected_version < oldConfig.config.version);
    const saved = await actions.invoke(goalsActions.configure, nextEdit);
    assert.equal(saved.config.version, oldConfig.config.version + 1);
    assert.equal((await state()).config.types.find(type => type.type_id === "work")?.name, "交付记录");
    await assert.rejects(actions.invoke(goalsActions.configure, { ...nextEdit, idempotency_key: "same-config" }), { code: "goals.event_config.no_changes" });
    const report = { goal_id, idempotency_key: "report", events: [{ type_id: "work", type_version: 1, title: "实际正文",
      fields: { body: "旧回执和原文保留" } }] };
    const before = (await state()).goal_event_cursor;
    await assert.rejects(actions.invoke(goalsActions.report, { ...report, idempotency_key: "bad-batch",
      events: [...report.events, { ...report.events[0]!, type_id: "missing" }] }), { code: "goals.event_type.version_not_found" });
    assert.equal((await state()).goal_event_cursor, before, "an invalid batch must not partially save its first fact");
    const recorded = await management.invoke(goalsActions.report, report);
    assert.equal(recorded.events.length, 1); assert.equal(recorded.events[0]?.actor_id, LOCAL_PERSON_ACTOR_ID);
    assert.equal(recorded.events[0]?.actor_kind, "user");
    assert.equal(recorded.events[0]?.payload.body, "旧回执和原文保留");
    assert.equal(recorded.completion_effect, false);
    assert.equal((await management.invoke(goalsActions.report, report)).replayed, true);
    // W1-b: an actor written into the input is dropped: the management call is the plain one and replays the person's report.
    const named = await management.invoke(goalsActions.report, { ...report, actor_id, actor_kind } as never);
    assert.equal(named.replayed, true); assert.deepEqual(named.events.map(event => [event.actor_id, event.actor_kind]), [[LOCAL_PERSON_ACTOR_ID, "user"]]);
    const runtimeReport = { ...report, idempotency_key: "runtime-report" };
    const runtimeRecorded = await actions.invoke(goalsActions.report, runtimeReport);
    assert.equal(runtimeRecorded.events[0]?.actor_id, actor_id);
    assert.deepEqual(await actions.invoke(goalsActions.report, runtimeReport), { ...JSON.parse(JSON.stringify(runtimeRecorded)), replayed: true });
    const progress = { goal_id, based_on_cursor: runtimeRecorded.goal_event_cursor, summary: "等待用户验收", idempotency_key: "progress" };
    const progressed = await actions.invoke(goalsActions.progress, progress);
    assert.equal(progressed.progress_summary.actor_id, actor_id);
    assert.deepEqual(await actions.invoke(goalsActions.progress, progress), { ...progressed, replayed: true });
    const typedProgress = { ...progress, idempotency_key: "typed-progress" };
    const typedProgressed = await management.invoke(goalPluginActions.progress, typedProgress);
    assert.equal(typedProgressed.progress_summary.actor_id, LOCAL_PERSON_ACTOR_ID);
    assert.equal((await management.invoke(goalPluginActions.progress, typedProgress)).replayed, true);
    const receiptQuery = { goal_id, idempotency_key: progress.idempotency_key };
    const receipt = { ...progressed, replayed: true };
    assert.deepEqual(await actions.invoke(goalsActions.progressReceipt, receiptQuery), receipt);
    assert.deepEqual(await actions.invoke(goalPluginActions.receipt, receiptQuery), receipt);
    assert.equal(await actions.invoke(goalsActions.progressReceipt, { ...receiptQuery, idempotency_key: "missing" }), null);
    const otherCaller = bindActionClient(host.actionClient(ref), () => ({ actor_id: "other-runtime", audience: "agent", principal: { kind: "assistant" },
      project_id: project.project_id, permissions: ["goals:read"] }));
    assert.equal(await otherCaller.invoke(goalsActions.progressReceipt, receiptQuery), null);
    // W1-b: naming the author in the input is dropped, so another caller still reads only its own (absent) receipt.
    assert.equal(await otherCaller.invoke(goalsActions.progressReceipt, { ...receiptQuery, actor_id } as never), null);
    await actions.invoke(goalsActions.create, { goal_id: "OTHER-GOAL", title: "另一个目标", idempotency_key: "other-goal" });
    assert.equal(await actions.invoke(goalsActions.progressReceipt, { ...receiptQuery, goal_id: "OTHER-GOAL" }), null);
    // D6 / P1-06 (#2829): a progress summary written against an older Goal cursor is not refused; the latest write is recorded.
    const staleProgress = await actions.invoke(goalsActions.progress, { ...progress, idempotency_key: "stale-progress" });
    assert.equal(staleProgress.progress_summary.actor_id, actor_id);
    const opened = await actions.invoke(goalsActions.concern, { goal_id, idempotency_key: "open", action: "open", title: "补齐说明",
      statement: "交付还需复查", blocks_closure: true, scope: { requirement_ids: ["human"] } });
    const asked = await actions.invoke(goalsActions.requestDecision, { goal_id, idempotency_key: "ask", purpose: "action",
      question: "可以发布吗？", options: [{ option_id: "yes", label: "发布", impact: "对外可见" }, { option_id: "no", label: "再等等", impact: "继续工作" }], scope: { action: "publish" } });
    const versions = { expected_config_version: (await state()).config.version, expected_agreement_version: (await state()).agreement.version };
    // The requirements are the platform's (contract-design §10): an agreement change cannot name one, let alone weaken it. W1-b: the field
    // is dropped before the handler, so what is left changes nothing and is refused as such, pointing to the platform's requirements.
    const requirementsBefore = (await state()).requirements;
    await assert.rejects(actions.invoke(goalsActions.agree, { goal_id, idempotency_key: "weaken", ...versions,
      revise_requirements: [{ requirement_id: "human", human_decision_required: false }] } as never), { code: "goals.event_agreement.no_changes" });
    assert.deepEqual((await state()).requirements, requirementsBefore);
    // W1-b: a Runtime naming itself a user is dropped; it is the Runtime's plain retry, and the report stays the Runtime's.
    const namedUser = await actions.invoke(goalsActions.report, { ...runtimeReport, actor_kind: "user" } as never);
    assert.equal(namedUser.replayed, true);
    assert.deepEqual(namedUser.events.map(event => [event.actor_id, event.actor_kind]), runtimeRecorded.events.map(event => [event.actor_id, event.actor_kind]));
    assert.notEqual(namedUser.events[0]?.actor_kind, "user");
    await assert.rejects(actions.invoke(goalsActions.citeDecision, { goal_id, decision_id: "fabricated", idempotency_key: "fake" }), { code: "goals.event_decision.not_found" });
    const incomplete = await actions.invoke(goalsActions.close, { goal_id, kind: "complete", reason: "申请收尾", idempotency_key: "blocked", ...versions });
    assert.equal(incomplete.completion_applied, false); assert.ok(incomplete.unmet_reasons.length > 0);
    const decision = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.recordTrustedDecision({ project_id, goal_id,
      authority: hostEventDecisionAuthority("web", project_id, "real-user", "accept"), idempotency_key: "accept", request_id: asked.decision_request.request_id,
      selected_option_id: "yes", conclusion: "可以发布", effects: [{ kind: "authorize_action", action: "publish" }], scope: { action: "publish" } }));
    const cited = await actions.invoke(goalsActions.citeDecision, { goal_id, idempotency_key: "cite", decision_id: decision.decision.decision_id, scope: { action: "publish" } });
    assert.equal(cited.decision.actor_id, "real-user", "citing preserves the original decision maker");
    // The person accepts the requirement on the platform (contract-design §10); Goals only reads it.
    await host.withProject(ref, runtime => goalApplicationOf(runtime).decide(project_id, goal_id, ["human"]));
    const followup = await actions.invoke(goalsActions.report, { ...report, idempotency_key: "followup-report" });
    await actions.invoke(goalsActions.concern, { goal_id, idempotency_key: "resolve", action: "resolve", concern_id: opened.concern.concern_id,
      reason: "工作事实已复查", supporting_event_ids: [followup.events[0]!.event_id] });
    const closed = await actions.invoke(goalsActions.close, { goal_id, kind: "complete", result: "交付已接受", reason: "用户已验收", idempotency_key: "close", ...versions });
    assert.equal(closed.completion_applied, true); assert.equal(closed.work_status, "completed");
    assert.equal((await actions.invoke(goalsActions.resume, { goal_id, idempotency_key: "resume", reason: "继续下一轮" })).work_status, "open");
    const now = await state();
    // Replacing the outcome is the person's to do (a Runtime would cite their approval of this change): the management door is the person.
    const agreed = await management.invoke(goalsActions.agree, { goal_id, idempotency_key: "change-outcome",
      expected_config_version: now.config.version, expected_agreement_version: now.agreement.version,
      outcome: "保留用户验收，并补充说明" });
    assert.equal(agreed.agreement.version, now.agreement.version + 1);
    const beforeDenied = (await state()).goal_event_cursor;
    await assert.rejects(host.actionClient(ref).invoke(managementCaller("foreign", configure.idempotency_key), goalsActions.configure, configure), { code: "actions.scope_mismatch" });
    for (const action of [
      goalsActions.configure, goalsActions.report, goalsActions.progress, goalsActions.concern, goalsActions.requestDecision,
      goalsActions.citeDecision, goalsActions.agree, goalsActions.close, goalsActions.resume,
    ] as const) {
      denied = action.capability_id;
      await assert.rejects(management.invoke<unknown, unknown>(action as never, { goal_id, idempotency_key: "denied" } as never), { code: "actions.plugin_disabled" });
    }
    denied = goalsActions.progress.capability_id;
    await assert.rejects(management.invoke(goalPluginActions.progress, { ...progress, idempotency_key: "denied-progress" }), { code: "actions.plugin_disabled" });
    denied = goalsActions.progressReceipt.capability_id;
    await assert.rejects(actions.invoke(goalPluginActions.receipt, receiptQuery), { code: "actions.plugin_disabled" });
    assert.equal((await state()).goal_event_cursor, beforeDenied);
    await host.close();
    const restarted = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    restarted.configurePersonalPlanning(home, withCatalog);
    try {
      const replay = await managementGoals(restarted.actionClient(ref), project_id).invoke(goalsActions.report, report);
      assert.equal(replay.replayed, true); assert.equal(replay.events[0]?.event_id, recorded.events[0]?.event_id);
      assert.equal(replay.goal_event_cursor, beforeDenied, "retry after restart must not append another report");
      assert.deepEqual(await bindActionClient(restarted.actionClient(ref), () => ({ actor_id: "runtime:commands", audit_actor_id: actor_id, audience: "agent", principal: { kind: "assistant" }, project_id, permissions: ["goals:read"] })).invoke(goalPluginActions.receipt, receiptQuery), receipt);
    } finally { await restarted.close(); }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

async function libraryFixture(displayName: string, plugin?: CallerPlugin) {
  const home = await mkdtemp(join(tmpdir(), "goals-library-actions-"));
  const project = await createGoalsOnlyProject(home, displayName);
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  let denied: string | undefined;
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, ...(plugin ? { pluginFixtures: { project: [plugin.definition] } } : {}), actionAvailability: (_caller, view) =>
    view.capability_id === denied ? { available: false, code: "actions.plugin_disabled", reason: "管理动作已停用" } : { available: true } });
  host.configurePersonalPlanning(home, withCatalog);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: ref.project_id,
    permissions: ["goals:read", "goals:write"], user_action: { source: "management", conversation_ref: "local-cli", message_ref: "explicit-command" } };
  return { home, ref, host, caller, client: typedActionClient(host.actionClient(ref)), block: (id?: string) => { denied = id; },
    close: async () => { await host.close(); await rm(home, { recursive: true, force: true }); } };
}

test("PLIB-15 board initialization (version 1, no name) keeps original receipts and requires trusted management through the registered action", async () => {
  const initializer = callerPlugin("boardinitializer", { "goals:read": true, "goals:write": true });
  const f = await libraryFixture("initial", initializer); const { host, ref, caller, client, block } = f;
  const input = { idempotency_key: "initial" };
  try {
    const asPlugin = await projectPluginCaller(host, ref, initializer, caller.permissions, { user_action: caller.user_action });
    for (const audience of ["mcp", "agent", "workflow", "plugin"] as const) {
      const claimed = audience === "plugin" ? asPlugin : { ...caller, audience };
      assert.equal((await client.discover(claimed)).some(v => v.capability_id === goalsActions.initialize.capability_id), false);
      await assert.rejects(client.invoke(claimed, goalsActions.initialize, input), { code: "actions.forbidden" });
    }
    await assert.rejects(client.invoke({ ...caller, user_action: undefined }, goalsActions.initialize, input), { code: "goals.management_required" });
    await assert.rejects(client.invoke({ ...caller, user_action: { ...caller.user_action!, source: "web" } }, goalsActions.initialize, input), { code: "goals.management_required" });
    await assert.rejects(client.invoke({ ...caller, project_id: "other" }, goalsActions.initialize, input), { code: "actions.scope_mismatch" });
    block(goalsActions.initialize.capability_id);
    await assert.rejects(client.invoke(caller, goalsActions.initialize, input), { code: "actions.plugin_disabled" });
    assert.equal(await host.withProject(ref, r => goalApplicationOf(r).goalsStore.getIdempotency(ref.project_id, caller.actor_id, `${GOALS_PLUGIN_ID}:initialize_board`, input.idempotency_key)), null);
    block();
    const old = await client.invoke(caller, goalsActions.initialize, input);
    assert.equal(old.replayed, false);
    assert.deepEqual(await client.invoke(caller, goalsActions.initialize, input), { ...old, replayed: true });
    assert.deepEqual(await client.invoke(caller, goalsActions.initialize, { ...input, project_id: "other" } as never), { ...old, replayed: true });
    assert.deepEqual(await client.invoke(caller, goalsActions.initialize, { ...input, title: "旧形状收的名称" } as never), { ...old, replayed: true }, "the old name field is not read");
    const snapshot = await bindActionClient(client, () => caller).invoke(goalsActions.snapshot, {});
    assert.equal(snapshot.board.project_id, ref.project_id);
    assert.equal("title" in snapshot.board, false, "the board no longer carries a name: the directory owns it");
    assert.equal(snapshot.cursor, old.observed_event_cursor);
  } finally { await f.close(); }
});

test("PLIB-15 the four actions whose contracts carried the board's name each have only version 1 in the project directory", async () => {
  const provider = { provider_id: GOALS_PLUGIN_ID, plugin_id: GOALS_PLUGIN_ID, title: goalsManifest.name, kind: "plugin" as const, project_id: "versions" };
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "versions",
    permissions: ["goals:read", "goals:write"], user_action: { source: "management", conversation_ref: "local-cli", message_ref: "explicit-command" } };
  const definitions = goalsManifest.actions!.filter(definition => definition.capability_id !== "goals.tree.decide" && definition.capability_id !== "goals.decisions.record");
  const harness = createIsolatedPluginHarness({
    defaultCaller: caller,
    plugins: [{
      id: GOALS_PLUGIN_ID,
      actions: definitions.map(definition => ({ ...definition, provider, availability: { available: true as const } })),
      invoke: () => { throw new Error("discovery-only test"); },
    }],
  });
  const entries = await harness.actions.discover(caller);
  for (const definition of [goalsActions.initialize, goalsActions.snapshot, goalsActions.contract, goalsActions.collection]) {
    assert.equal(entries.filter(entry => entry.capability_id === definition.capability_id).length, 1, definition.capability_id);
  }
});

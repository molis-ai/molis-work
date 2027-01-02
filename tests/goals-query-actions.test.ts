import { goalMomentumInput, renderGoalHistory } from "@molis-ai/molis-work-plugin-goals/page";
import { withGoalLocale } from "./goals-page-mount.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, cachedMolisWorkWebView, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { buildGoalMomentumGraph, goalsActions, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { goalDecisionMethods, goalDecompositionReviewStatuses, goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import { ActionError, bindActionClient, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { finishPage, pageByKey, pageSize } from "../plugins/native/goals/dist/pagination.js";
import { materializeGoalEventHistory, goalEventHistoryKinds } from "./goal-event-history-fixture.js";
import { readTestGoalCollection } from "./fixtures/web-view.js";
import { goalApplicationOf, boardSnapshot } from "./fixtures/goal-application.js";

const goalsWords = pluginPackageText(goalsManifest);
assert.ok(goalsWords);
const withGoalsWords = <T>(draw: () => T): T => runWithLocale("zh", () => runWithRegisteredText(goalsWords, draw));

test("Goals query actions preserve full bodies, cursor order, scope and live policy for action consumers", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-query-actions-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Queries", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  let denied: string | undefined;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null,
    actionAvailability: (_caller, view) => view.capability_id === denied
      ? { available: false, code: "actions.plugin_disabled", reason: "当前查询已停用" } : { available: true } });
  const actions = bindActionClient(host.actionClient(ref), () => ({ actor_id: "query-reader", audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: project.project_id, permissions: ["goals:read", "goals:write"] }));
  const goal_id = "QUERY-GOAL", project_id = project.project_id;
  try {
    await actions.invoke(goalsActions.create, { goal_id, title: "保持原始记录", outcome: "分页能读到全部原文", idempotency_key: "create" });
    const noteIds: string[] = [];
    for (let i = 0; i < 4; i++) noteIds.push((await actions.invoke(goalsActions.note, {
      goal_id, body: `原文 ${i} <script>保留但转义</script>`, idempotency_key: `note-${i}`,
    })).event_id);
    const state = await actions.invoke(goalsActions.state, { goal_id });
    assert.equal(state.intent.title, "保持原始记录");
    assert.equal(state.agreement.outcome, "分页能读到全部原文");
    assert.equal(state.work_status, "open");
    const snapshot = await actions.invoke(goalsActions.snapshot, {});
    assert.deepEqual(snapshot, await host.withProject(ref, r => withGoalsWords(() => boardSnapshot(r.store, project_id))));
    assert.deepEqual(await host.actionClient(ref).invoke({ actor_id: "second-reader", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id, permissions: ["goals:read"] }, goalsActions.snapshot, {}), snapshot);
    const contract = await actions.invoke(goalsActions.contract, { goal_id });
    assert.deepEqual(contract, await host.withProject(ref, r => withGoalsWords(() => goalApplicationOf(r).goalQueries.readGoalContract(project_id, goal_id))));
    const checkReadBoundary = async <Input, Output>(action: ActionDefinition<Input, Output>, input: Input) => {
      // An identity named in the input is dropped before the read: the answer is the caller's own, as without it.
      assert.deepEqual(await actions.invoke(action, { ...input, actor_id: "forged" } as never), await actions.invoke(action, input));
      await assert.rejects(host.actionClient(ref).invoke({ actor_id: "reader", audience: "mcp", principal: { kind: "mcp_client", client_id: "reader" }, project_id: ref.project_id, permissions: [] }, action, input), { code: "actions.forbidden" });
    };
    await checkReadBoundary(goalsActions.snapshot, {});
    await checkReadBoundary(goalsActions.contract, { goal_id });
    const collection = await actions.invoke(goalsActions.collection, {});
    assert.deepEqual(collection, await host.withProject(ref, r => withGoalsWords(() => readTestGoalCollection(r.store, goalApplicationOf(r), project_id))));
    assert.equal(collection.goals[0]?.goal.goal_id, goal_id);
    await checkReadBoundary(goalsActions.collection, {});
    await assert.rejects(host.actionClient(ref).invoke({ actor_id: "query-reader", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "foreign", permissions: ["goals:read"] }, goalsActions.snapshot, {}), { code: "actions.scope_mismatch" });
    await assert.rejects(host.actionClient(ref).invoke({ actor_id: "query-reader", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "foreign", permissions: ["goals:read"] }, goalsActions.contract, { goal_id }), { code: "actions.scope_mismatch" });
    const document = await actions.invoke(goalsActions.document, { goal_id });
    assert.deepEqual(document.state, state);
    assert.equal(document.description.title, "保持原始记录");
    assert.equal(document.description.outcome, "分页能读到全部原文");
    assert.equal(document.timeline.items[0]?.event_id, noteIds.at(-1));
    assert.deepEqual(document.transfer, { available: false, kind: null });
    await assert.rejects(actions.invoke(goalsActions.document, { goal_id: "MISSING" }), { code: "goals.not_found" });
    // A project named in the input is dropped before the read: the document is the one of the caller's own project.
    assert.deepEqual(await actions.invoke(goalsActions.document, { goal_id, project_id: "foreign" } as never), document);
    await assert.rejects(host.actionClient(ref).invoke({ actor_id: "query-reader", audience: "mcp", principal: { kind: "mcp_client", client_id: "query-reader" }, project_id: "foreign", permissions: ["goals:read"] },
      goalsActions.document, { goal_id }), { code: "actions.scope_mismatch" });
    const { goal: codingGoal } = await actions.invoke(goalPluginActions.contract, { goal_id });
    const { observed_event_cursor: _cursor, ...codingState } = await actions.invoke(goalPluginActions.state, { goal_id });
    const coding = { goal: codingGoal, state: codingState };
    assert.equal(coding.goal.goal_id, goal_id); assert.equal(coding.state.goal_event_cursor, state.goal_event_cursor);
    const directory = await actions.invoke(goalsActions.directoryItem, { goal_id });
    assert.equal(directory?.title, state.intent.title);
    assert.equal(await actions.invoke(goalsActions.directoryItem, { goal_id: "MISSING" }), null);
    // The resume facts are Goals' own summary now (batch 44 C7): Goals' own pick, as the directory names it (no host focus since decision 77).
    const resumed = await actions.invoke(goalsActions.resumeSummary, {});
    assert.deepEqual([resumed.focus?.subject, resumed.focus?.title], [{ kind: "goal", id: goal_id }, directory!.title]);
    const ascending: string[] = [];
    let after_cursor: number | undefined;
    do {
      const page = await actions.invoke(goalsActions.events, { goal_id, limit: 2, ...(after_cursor === undefined ? {} : { after_cursor }) });
      assert.ok(page.events.length <= 2);
      ascending.push(...page.events.map(event => event.event_id));
      after_cursor = page.next_cursor ?? undefined;
    } while (after_cursor !== undefined);
    assert.equal(new Set(ascending).size, ascending.length);
    assert.deepEqual(ascending.slice(-4), noteIds);
    const descending: string[] = [];
    let before_cursor: number | undefined;
    do {
      const page = await actions.invoke(goalsActions.latestEvents, { goal_id, limit: 2, ...(before_cursor === undefined ? {} : { before_cursor }) });
      descending.push(...page.events.map(event => event.event_id));
      before_cursor = page.next_cursor ?? undefined;
    } while (before_cursor !== undefined);
    assert.deepEqual(descending, ascending.toReversed());
    const timeline = await actions.invoke(goalsActions.timeline, { goal_id, limit: 2 });
    assert.deepEqual(timeline.items.map(item => item.event_id), noteIds.slice(-2).reverse());
    const event_id = noteIds[3]!;
    const event = await actions.invoke(goalsActions.event, { goal_id, event_id });
    assert.equal(event.actor_id, "query-reader");
    assert.deepEqual(event.payload, { operation: "observation_note", body: "原文 3 <script>保留但转义</script>" });
    const history = await actions.invoke(goalsActions.history, { goal_id, limit: 2 });
    assert.equal(history.items[0]?.item_id, event_id); assert.ok(history.next_cursor);
    const nextHistory = await actions.invoke(goalsActions.history, { goal_id, limit: 2, before_cursor: history.next_cursor });
    assert.equal(nextHistory.items.filter(item => history.items.some(first => first.item_id === item.item_id)).length, 0);
    const body = await actions.invoke(goalsActions.historyItem, { goal_id, item_id: event_id });
    assert.equal(body?.item.original_id, event_id);
    assert.ok(body);
    assert.deepEqual(body.work_event, event);
    assert.equal("html" in body, false);
    const html = withGoalLocale("zh", () => renderGoalHistory(body));
    assert.match(html, /原文 3 &lt;script&gt;保留但转义&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.equal(await actions.invoke(goalsActions.historyItem, { goal_id, item_id: "MISSING" }), null);
    await actions.invoke(goalsActions.create, { goal_id: "OTHER-GOAL", title: "另一个目标", idempotency_key: "other" });
    await assert.rejects(actions.invoke(goalsActions.event, { goal_id: "OTHER-GOAL", event_id }), { code: "goals.event.not_found" });
    await assert.rejects(actions.invoke(goalsActions.events, { goal_id, limit: 101 }), { code: "actions.input_invalid" });
    // Reported work events stay isolated per Goal in goals.collection, and applied closures propagate completed into buildGoalMomentumGraph.
    await actions.invoke(goalsActions.configure, { goal_id, idempotency_key: "query:configure",
      types: [{ type_id: "work", version: 1, name: "交付", purpose: "保留工作事实",
        fields: [{ field_id: "body", name: "正文", purpose: "原文", format: "longtext" as const, required: true }] }],
      requirement_bindings: [] });
    const reportedWorkId = (await actions.invoke(goalsActions.report, { goal_id, idempotency_key: "query:report",
      events: [{ type_id: "work", type_version: 1, title: "交付正文", fields: { body: "隔离工作正文" } }] })).events[0]!.event_id;
    const otherState = await actions.invoke(goalsActions.state, { goal_id: "OTHER-GOAL" });
    const otherClosed = await actions.invoke(goalsActions.close, { goal_id: "OTHER-GOAL", kind: "complete", result: "已完成",
      reason: "无未满足要求", idempotency_key: "other:close",
      expected_config_version: otherState.config.version, expected_agreement_version: otherState.agreement.version });
    assert.equal(otherClosed.completion_applied, true);
    const isolatedCollection = await actions.invoke(goalsActions.collection, {});
    const collectedGoal = (id: string) => isolatedCollection.goals.find(candidate => candidate.goal.goal_id === id)!;
    assert.ok(collectedGoal(goal_id).events.some(event => event.event_id === reportedWorkId), "a work event belongs to the Goal it was reported on");
    assert.ok(!collectedGoal("OTHER-GOAL").events.some(event => event.event_id === reportedWorkId), "a work event is not attached to another Goal");
    assert.ok(collectedGoal("OTHER-GOAL").events.some(event => event.event_id === otherClosed.event_id));
    const momentum = buildGoalMomentumGraph(isolatedCollection.goals.map(goalMomentumInput), isolatedCollection.snapshot.relations);
    const momentumNode = (id: string) => momentum.nodes.find(candidate => candidate.goal_id === id)!;
    assert.equal(momentumNode(goal_id).completed, false);
    assert.equal(momentumNode("OTHER-GOAL").completed, true);
    // A project named in the input is dropped before the read: the state is the one of the caller's own project.
    assert.deepEqual(await actions.invoke(goalsActions.state, { goal_id, project_id: "foreign" } as never), await actions.invoke(goalsActions.state, { goal_id }));
    await assert.rejects(host.actionClient(ref).invoke({ actor_id: "query-reader", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "foreign", permissions: ["goals:read"] }, goalsActions.state, { goal_id }), { code: "actions.scope_mismatch" });
    denied = goalsActions.state.capability_id;
    await assert.rejects(actions.invoke(goalsActions.state, { goal_id }), { code: "actions.plugin_disabled" });
    await assert.rejects(actions.invoke(goalPluginActions.state, { goal_id }), { code: "actions.plugin_disabled" });
    denied = goalsActions.resumeSummary.capability_id;
    await assert.rejects(actions.invoke(goalsActions.resumeSummary, {}), { code: "actions.plugin_disabled" });
    denied = goalsActions.document.capability_id;
    await assert.rejects(actions.invoke(goalsActions.document, { goal_id }), { code: "actions.plugin_disabled" });
    denied = goalsActions.snapshot.capability_id;
    await assert.rejects(actions.invoke(goalsActions.snapshot, {}), { code: "actions.plugin_disabled" });
    denied = goalsActions.contract.capability_id;
    await assert.rejects(actions.invoke(goalsActions.contract, { goal_id }), { code: "actions.plugin_disabled" });
    await assert.rejects(actions.invoke(goalPluginActions.contract, { goal_id }), { code: "actions.plugin_disabled" });
    denied = goalsActions.collection.capability_id;
    await assert.rejects(actions.invoke(goalsActions.collection, {}), { code: "actions.plugin_disabled" });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("query contracts read the completion, human requirements and event payloads of projects with earlier history", async () => {
  for (const kind of goalEventHistoryKinds) {
    const home = await mkdtemp(join(tmpdir(), `goals-query-history-${kind}-`));
    const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
    const fixture = materializeGoalEventHistory(kind, home);
    const ref = molisWorkHostProjectReference({ databasePath: fixture.path, projectId: "goalboard-v1-demo" });
    const actions = bindActionClient(host.actionClient(ref), () => ({ actor_id: "migration-reader", audience: "user", principal: { kind: "human", entry: "workbench" },
      project_id: ref.project_id, permissions: ["goals:read"] }));
    try {
      const snapshot = await actions.invoke(goalsActions.snapshot, {});
      assert.deepEqual(snapshot, await host.withProject(ref, r => withGoalsWords(() => boardSnapshot(r.store, ref.project_id))));
      const collection = await actions.invoke(goalsActions.collection, {});
      assert.deepEqual(collection, await host.withProject(ref, r => withGoalsWords(() => readTestGoalCollection(r.store, goalApplicationOf(r), ref.project_id))));
      assert.deepEqual(await actions.invoke(goalsActions.snapshot, {}), snapshot, "collection reads must not write history or attention");
      for (const goal of snapshot.goals) {
        assert.deepEqual(await actions.invoke(goalsActions.contract, { goal_id: goal.goal_id }),
          await host.withProject(ref, r => goalApplicationOf(r).goalQueries.readGoalContract(ref.project_id, goal.goal_id)));
      }
      const core = await actions.invoke(goalsActions.state, { goal_id: "CORE" });
      assert.equal(core.work_status, "completed");
      assert.equal(core.closure, null);
      const human = await actions.invoke(goalsActions.state, { goal_id: "OLD-HUMAN" });
      assert.equal(human.requirements.find(item => item.requirement_id === "OLD-HUMAN-C1")?.origin?.kind, "imported_acceptance_criterion");
      const platformReq = await host.withProject(ref, r => goalApplicationOf(r).acceptanceView(ref.project_id, "OLD-HUMAN").requirements.find(item => item.id === "OLD-HUMAN-C1"));
      assert.equal(platformReq?.requires_person, true);
      const directory = await actions.invoke(goalsActions.list, { limit: 100 });
      for (const goal of directory.goals) {
        const state = await actions.invoke(goalsActions.state, { goal_id: goal.goal_id });
        const document = await actions.invoke(goalsActions.document, { goal_id: goal.goal_id });
        assert.deepEqual(document.state, state);
        assert.equal(document.description.title, goal.title);
        if (goal.goal_id === "CORE") {
          assert.equal(document.transfer.kind, "reopen_event_completed");
          assert.ok(document.timeline.items.some(item => item.source !== "event_work"), "the journal's earlier records remain in the document");
        }
        assert.equal(state.work_status, goal.work_status);
        const page = await actions.invoke(goalsActions.events, { goal_id: goal.goal_id, limit: 100 });
        for (const event of page.events) {
          assert.equal(event.project_id, ref.project_id); assert.equal(event.goal_id, goal.goal_id);
          if (event.kind === "report") assert.ok(Object.values(event.payload).every(value => typeof value === "string"));
        }
      }
    } finally { await host.close(); await rm(fixture.directory, { recursive: true, force: true }); }
  }
});


test("Goal definitions take only the four decision methods and the two review statuses", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-definition-values-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Values", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const project_id = project.project_id;
  try {
    // Pin the allowed values at the contract and the refusals at the command boundary.
    assert.deepEqual(goalDecisionMethods, ["automated_check", "measurement", "inspection", "human_decision"]);
    assert.deepEqual(goalDecompositionReviewStatuses, ["complete", "paused"]);
    await assert.rejects(host.withProject(ref, r => goalApplicationOf(r).goals.commands.createGoal(project_id, { title: "新目标", outcome: "o", why: "w", business_logic: "b",
      acceptance_criteria: [{ statement: "试玩", decision_method: "playtest" as never, pass_condition: "能进球" }] },
      { actor_id: "user", idempotency_key: "new-goal" })), { code: "goals.goal.acceptance_invalid", text_key: "goals.error.acceptance-method-invalid" });
    await assert.rejects(host.withProject(ref, r => goalApplicationOf(r).goals.commands.createGoal(project_id, { title: "新目标", outcome: "o", why: "w", business_logic: "b",
      acceptance_criteria: [], decomposition_review: { status: "closed_leaf" as never, coverage: [], open_goal_ids: [], next_step: "" } },
      { actor_id: "user", idempotency_key: "new-review" })), { code: "goals.goal.decomposition_review_invalid", text_key: "common.error.invalid" });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("Web cache keeps the cursor of its authorized collection when a write lands before composition", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-collection-cache-"));
  const project = await withCatalog({ homeDirectory: home }, c => c.createProject({ display_name: "Cache", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const actions = bindActionClient(host.actionClient(ref), () => ({ actor_id: "cache-user", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id,
    permissions: ["goals:read", "goals:write"] }));
  try {
    await actions.invoke(goalsActions.create, { goal_id: "before", title: "原目标", idempotency_key: "before" });
    await host.withProject(ref, r => r);
    let interleave = true;
    const delayed: BoundActionClient = fakeBoundActionClient({ discover: actions.discover, async invoke(definition, input) {
      const result = await actions.invoke(definition, input);
      if (interleave) {
        interleave = false;
        await actions.invoke(goalsActions.create, { goal_id: "after", title: "读取期间新增", idempotency_key: "after" });
      }
      return result;
    } });
    const first = await delayed.invoke(goalsActions.collection, {});
    assert.equal(first.goals.some(item => item.goal.goal_id === "after"), false);
    const next = await delayed.invoke(goalsActions.collection, {});
    assert.equal(next.goals.some(item => item.goal.goal_id === "after"), true);
    assert.ok(next.snapshot.cursor > first.snapshot.cursor);
    const cache = new Map(), options = { databasePath: project.database_path, projectId: project.project_id, homeDirectory: home };
    assert.equal("goals" in cachedMolisWorkWebView(cache, options), false, "platform WebView cache stores no Goals collection");
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("Goals pagination rejects page_size <= 0 or non-integer and advances cleanly by cursor", () => {
  for (const bad of [0, -1, -50, 1.5, Number.NaN]) {
    assert.throws(() => pageSize({ page_size: bad }), (err: unknown) => err instanceof ActionError && err.code === "actions.input_invalid", `pageSize(${bad}) must throw invalid`);
    assert.throws(() => finishPage(["a", "b"], bad, (x) => x), (err: unknown) => err instanceof ActionError && err.code === "actions.input_invalid", `finishPage(${bad}) must throw invalid`);
    assert.throws(() => pageByKey(["a", "b"], { page_size: bad }, (x) => x), (err: unknown) => err instanceof ActionError && err.code === "actions.input_invalid", `pageByKey(${bad}) must throw invalid`);
  }
  assert.deepEqual(pageByKey(["a", "b", "c"], { page_size: 2 }, (x) => x), { items: ["a", "b"], next_cursor: "b" });
  assert.deepEqual(pageByKey(["a", "b", "c"], { page_size: 2, cursor: "b" }, (x) => x), { items: ["c"], next_cursor: null });
});

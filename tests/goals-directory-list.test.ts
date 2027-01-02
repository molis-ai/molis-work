import assert from "node:assert/strict";
import test from "node:test";
import { isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { ActionDefinition, WorkItemNextInput, WorkItemNextResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { readFileSync } from "node:fs";
import { buildGoalCollectionModel, GOAL_DISPLAY_STATUSES, goalsManifest, type GoalsTreeItem } from "@molis-ai/molis-work-plugin-goals";
import type { GoalRecord, GoalRelationRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { createTreeRenderer } from "@molis-ai/molis-work-plugin-goals/page";
import { createGoalItemHandlers, createGoalsPresentationHandlers } from "../plugins/native/goals/dist/presentation.js";
import type { GoalCollectionStateRow } from "../plugins/native/goals/dist/module/presentation-read.js";

test("Goals visits current work in tree order and keeps unfinished children of completed goals", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en"), shippedPagePack("goals", "en")] }));
  const seed: GoalRecord = JSON.parse(readFileSync(new URL("./fixtures/goals-page-golden/view.json", import.meta.url), "utf8")).goals[0].goal;
  const goal = (goal_id: string, priority = 1, fields: Partial<GoalRecord> = {}): GoalRecord => ({
    ...seed, goal_id, title: "Plan " + goal_id, fulfillment_state: "unmet", archived_at: null, trashed_at: null, priority, ...fields,
  });
  const goals = [goal("later"), goal("decide", 9), goal("old", 8, { archived_at: seed.created_at }), goal("start", 2),
    goal("step"), goal("removed", 8, { trashed_at: seed.created_at }), goal("done"), goal("child"), goal("run"), goal("dropped", 5)];
  const part = (from_goal_id: string, to_goal_id: string): GoalRelationRecord => ({ from_goal_id, to_goal_id, type: "part_of", state: "active",
    project_id: seed.project_id, relation_id: from_goal_id, reason: "", created_by: "person", created_at: seed.created_at, deactivated_at: null });
  const relations = [part("decide", "start"), part("run", "start"), part("step", "run"), part("child", "done")];
  const states = new Map(goals.map(({ goal_id, archived_at, trashed_at }): [string, GoalCollectionStateRow] => [goal_id, {
    // 91B-2: a Goal called off is no current work either, so the directory leaves it out like a completed one.
    goal_id, is_current: !archived_at && !trashed_at, has_owner: true, owner_adopted_by: null, work_status: goal_id === "done" ? "completed" : goal_id === "dropped" ? "cancelled" : "open",
    pending_decision_question: goal_id === "decide" ? "Which date?" : null, blocking_concern_title: null,
    latest_closure_result: null, agreement_outcome: null, has_progress: goal_id === "run", progress_summary: null,
    progress_next_step: goal_id === "run" ? "Send agenda" : ["old", "removed", "done", "dropped"].includes(goal_id) ? "Stale step" : null, progress_next_actor: null, has_report: false,
  }]));
  const unused = (): never => assert.fail("The tree only needs current goals, relations and batched status");
  const handlers = createGoalsPresentationHandlers(seed.project_id, { listGoals: () => goals, listRelations: () => relations, getGoal: unused },
    { readState: unused, readWorkStatus: unused }, read => read(), Promise.resolve(), unused,
    { readCollectionStates: () => states, readValues: unused, readWorkStatuses: unused, readSearchSummaries: unused });
  const id = goalsManifest.plugin_uuid, provider = { provider_id: id, plugin_id: id, kind: "plugin" as const, title: goalsManifest.name };
  const source = goalsManifest.actions!.find(entry => isDirectoryListSource(entry.action))!;
  const handler = handlers.find(entry => entry.capability_id === source.capability_id)!;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: source.action.permissions },
    plugins: [{ id, actions: [{ ...source, provider, availability: { available: true } }],
    invoke: (_reference, input, caller) => handler.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  const list = (limit: number) => boundActions.invoke(source as ActionDefinition<{ limit: number }, unknown>, { limit });
  assert.deepEqual(await list(10), { tools: { page: "directory", search: { key: "common.directory-list.search" },
      add: { label: { key: "goals.dialogs-ui.new-goal" }, target: "intake", id: "goal" },
      filters: [{ id: "state", label: { key: "common.directory-list.state" }, choices: [
        { value: "all", label: { key: "common.directory-list.all" } },
        { value: "waiting", label: { key: "common.directory-list.waiting" } },
        { value: "running", label: { key: "common.directory-list.running" } },
      ] }] },
    sections: [{ rows: [
    { id: "start", title: "Plan start", kind: "goal" }, { id: "run", title: "Plan run", kind: "goal", state: "running" },
    { id: "step", title: "Plan step", kind: "goal" }, { id: "decide", title: "Plan decide", kind: "goal", state: "waiting" },
    { id: "later", title: "Plan later", kind: "goal" }, { id: "child", title: "Plan child", kind: "goal" },
  ] }], more: 0 });

  const nextSource = goalsManifest.actions!.find(entry => entry.capability_id === "goals.items.next")!;
  const nextHandler = createGoalItemHandlers(seed.project_id, { ...handler, handle: unused }, { getGoal: unused },
    { readState: unused }, read => read(), Promise.resolve(),
    { readCollectionStates: () => states, readValues: unused, readWorkStatuses: unused, readSearchSummaries: unused })
    .find(entry => entry.capability_id === nextSource.capability_id)!;
  const nextHarness = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: seed.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: nextSource.action.permissions },
    plugins: [{ id, actions: [{ ...nextSource, provider, availability: { available: true } }],
      invoke: (_reference, input, caller) => nextHandler.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  const subjects = ["run", "decide", "old", "removed", "done", "dropped", "missing"].map(id => ({ kind: "goal", id }));
  const next = await nextHarness.boundActions.invoke(nextSource as ActionDefinition<WorkItemNextInput, WorkItemNextResult>, { subjects });
  assert.deepEqual(next.items.map(item => item.next?.text ?? null), ["Send agenda", "Which date?", null, null, null, null, null]);

  const renderer = createTreeRenderer({ translate: String, escapeHtml: String, icon: String,
    renderStatus: String, renderActionStatus: String, renderVisibleGoalStatus: item => item.display_status, displayStatuses: GOAL_DISPLAY_STATUSES });
  const items = goals.filter(item => ["start", "decide", "later"].includes(item.goal_id)).map((goal): GoalsTreeItem =>
    ({ goal, status: "execution_pending", display_status: "continue", relations: [] }));
  const view = { goals: items, snapshot: { relations }, active_goal_id: null, archived_goals: [], trashed_goals: [],
    counts: { executing: 0, waiting_for_human: 0, execution_pending: items.length, execution_blocked: 0, invalidated: 0 } };
  const collection = buildGoalCollectionModel(view, "decide", false, false, String);
  for (const html of [renderer.renderGoalStageList(view, collection), renderer.renderGoalRefreshDirectory(view, collection)]) {
    assert.match(html, /data-tree-depth="1" data-goal-id="decide"/);
    assert.match(html, /data-select-goal="decide" aria-pressed="true"/);
    assert.match(html, /data-tree-toggle/);
  }
});

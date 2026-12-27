import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { managementGoals } from "./goal-management-caller.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createMolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { runV1Cli } from "@molis-ai/molis-work-app-local-host/testing";
import type { GoalTreeProposalDecisionResult, GoalTreeProposalListResult, GoalTreeApplicationApi } from "@molis-ai/molis-work-plugin-goals";
import type { TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { mcpGoalReviews, prepareGoalReview, webGoalReviews } from "./fixtures/project-review-entry.js";

test("the CLI and the management MCP read the Goal/Relation proposal the person decides in the workbench, across Host restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-proposal-chain-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  // A project of the Home's catalog, made the way the app makes one: its Board is initialised, and the access settings can grant for it.
  const project = await catalog.createProject({ display_name: "Proposal chain", actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
  const { database_path: databasePath, project_id: projectId } = project;
  catalog.close();
  const host = createMolisWorkLocalHost({ homeDirectory: directory, membersWithoutCatalog: "every shipped plugin" });
  const reference = molisWorkHostProjectReference({ databasePath, projectId });
  const client = managementGoals(host.actionClient(reference), projectId);
  const runtimeHost = {
    homeDirectory: directory,
    runtimeContext: { runtime_id: "chain", stable_work_context_id: "session", host_declares_stable: true },
  };
  const runtime = new MolisWorkServer("runtime", { databasePath, projectId, webBaseUrl: "http://127.0.0.1:4173" }, runtimeHost, host);
  // The MCP server below binds this Host to the Home, and a Home has one Host: the same Host serves the access settings the grant goes through.
  const served = await serveTestHost(null, { home: directory, host });
  async function cli<T>(operation: string, input: object): Promise<T> {
    const lines: string[] = [];
    const original = console.log;
    console.log = (...values: unknown[]) => { lines.push(values.map(String).join(" ")); };
    try {
      assert.equal(await runV1Cli([operation, "--db", databasePath, "--json", JSON.stringify(input)], { localHost: host }), 0);
      return JSON.parse(lines.at(-1)!) as T;
    } finally { console.log = original; }
  }
  const snapshot = () => client.invoke(goalsActions.snapshot, {});
  try {
    await grantGoalsMcp(served, project, "runtime:chain");
    const created = JSON.parse(await runtime.callTool("molis_work_v1_action_goals.create", {
      goal_id: "draft", title: "整理开发入口", outcome: "提案先保存，用户决定后生效", idempotency_key: "start",
    }));
    assert.equal(created.goal.goal_id, "draft");
    const note = JSON.parse(await runtime.callTool("molis_work_v1_action_goals.note", {
      goal_id: "draft", body: "用户确认以后才能创建子目标", idempotency_key: "source-note",
    }));
    assert.equal(note.recorded, true);
    const replayNote = JSON.parse(await runtime.callTool("molis_work_v1_action_goals.note", {
      goal_id: "draft", body: "用户确认以后才能创建子目标", idempotency_key: "source-note",
    }));
    assert.equal(replayNote.replayed, true);
    const proposeInput = {
      root_goal_id: "draft",
      summary: "新增一个仍需补全要求的子目标", idempotency_key: "propose",
      items: [{
        item_id: "child", kind: "goal", operation: "create",
        payload: { goal_id: "child", title: "整理管理入口", outcome: "入口可核对" },
        source_refs: ["conversation://proposal-chain"], reason: "记录用户希望整理的入口", confidence: 1,
        affected_objects: [{ object_type: "goal", object_id: "child" }],
      }, {
        item_id: "child-parent", kind: "relation", operation: "create",
        payload: { from_goal_id: "child", to_goal_id: "draft", type: "part_of", reason: "子目标属于本次整理" },
        source_refs: ["conversation://proposal-chain"], reason: "明确父子关系", confidence: 1,
        affected_objects: [{ object_type: "goal", object_id: "child" }, { object_type: "goal", object_id: "draft" }],
      }],
    };
    // The management caller submits as the person on this machine; an identity or Runtime Session named in the arguments is dropped
    // (W1-b), never recorded. (The CLI's `goal-tree-*` commands were removed, PEQ-15; the person reaches the same actions as the management caller.)
    const proposed = await client.invoke(goalsActions.treeSubmit, { ...proposeInput, actor_id: "runtime:chain:session", submitted_session_id: "forged-session" } as never) as
      ReturnType<GoalTreeApplicationApi["submitGoalTreeProposal"]>;
    assert.equal(proposed.proposal.submitted_by, LOCAL_PERSON_ACTOR_ID);
    assert.equal(proposed.proposal.submitted_session_id, null);
    assert.equal((await snapshot()).goals.some((goal) => goal.goal_id === "child"), false);
    const listed = JSON.parse((await runtime.callTool("molis_work_v1_action_goals.tree.read", {
      proposal_id: proposed.proposal.proposal_id,
    }))) as GoalTreeProposalListResult;
    assert.equal(listed.proposals[0]!.proposal_id, proposed.proposal.proposal_id);
    const checkInput = { proposal_id: proposed.proposal.proposal_id, idempotency_key: "check-proposal" };
    const check = async () => await client.invoke(goalsActions.treeCheck, checkInput as never) as ReturnType<GoalTreeApplicationApi["checkGoalTreeProposal"]>;
    const checked = await check();
    assert.deepEqual(checked.conflict_item_ids, []);
    const checkedSnapshot = await snapshot();
    assert.deepEqual(await check(), checked);
    // An identity named in the check is dropped the same way: it is the person's check, repeated.
    assert.deepEqual(await client.invoke(goalsActions.treeCheck, { ...checkInput, actor_id: "runtime:chain:session" } as never), checked);
    assert.deepEqual(await snapshot(), checkedSnapshot, "a repeated management check preserves the stored item checks and history");
    // R2-02: the real Runtime discovers and calls the current planning-output contract.
    const runtimeChecked = JSON.parse(await runtime.callTool("molis_work_v1_action_goals.tree.check", {
      proposal_id: proposed.proposal.proposal_id, idempotency_key: "check-proposal-runtime",
    })) as { conflict_item_ids: string[] };
    assert.deepEqual(runtimeChecked.conflict_item_ids, checked.conflict_item_ids);
    assert.equal((await snapshot()).goals.some((goal) => goal.goal_id === "child"), false);
    const beforeDenied = await snapshot();
    await assert.rejects(
      () => runtime.callTool("molis_work_v1_review_request", { request_id: proposed.proposal.proposal_id }),
      (error: unknown) => error instanceof ActionError && error.code === "mcp.authority_denied"
        && error.kind === "forbidden" && error.text_key === "common.error.forbidden",
    );
    await assert.rejects(
      () => runtime.callTool("molis_work_v1_review_decide", {
        proposal_id: proposed.proposal.proposal_id,
        user_confirmed: true,
        confirmation_summary: "模型声称用户批准",
        runtime_actor_id: "forged-user",
        confirm_all_pending: true,
        idempotency_key: "forged-decision",
      }),
      (error: unknown) => error instanceof ActionError && error.code === "mcp.tool_unknown" && error.text_key === "common.error.not-found",
    );
    assert.deepEqual(await snapshot(), beforeDenied);
    const draft = prepareGoalReview(goalsActions.treeDecide, { proposal_id: proposed.proposal.proposal_id,
      decisions: [{ item_id: "child", decision: "confirm" }, { item_id: "child-parent", decision: "confirm" }],
      reason: "确认创建这个子目标及父子关系", idempotency_key: "decide",
    });
    const original = await cli<ReviewRequest>("review-request", { project_id: projectId, ...draft });
    const command = { reference: original.reference, choice_id: "apply", request_key: "decide" } as TrustedReviewCommand;
    // The CLI reads it and decides nothing: the request is as it was, and the person answers it in the workbench.
    await assert.rejects(cli("review-decide", { project_id: projectId, ...command }), { code: "actions.input_invalid", text_key: "workbench.cli.protocol-unknown-op" });
    assert.deepEqual(await snapshot(), beforeDenied);
    assert.deepEqual(await cli<ReviewRequest>("review-request", { project_id: projectId, ...draft }), original);
    const web = webGoalReviews(served.web, projectId), decided = await web.submit<GoalTreeProposalDecisionResult>(command);
    assert.deepEqual(decided.result?.applied_item_ids, ["child", "child-parent"]);
    assert.ok(decided.result?.proposal.decisions.every(decision => decision.actor_id === LOCAL_PERSON_ACTOR_ID && decision.authority_source === "web"));
    const afterDecision = await snapshot();
    assert.ok(afterDecision.goals.find((goal) => goal.goal_id === "child"));
    assert.ok(afterDecision.relations.some((relation) => relation.from_goal_id === "child" && relation.to_goal_id === "draft" && relation.type === "part_of"));
    const management = new MolisWorkServer("management", null, null, host);
    try {
      // Both management doors read the person's decision by the request's own reference; neither has an answer to give.
      const settled = await mcpGoalReviews(management, projectId, databasePath).read({ reference: original.reference });
      assert.equal(settled.decision?.decision_id, decided.record.decision_id);
      assert.deepEqual(await cli<ReviewRequest>("review-request", { project_id: projectId, reference: original.reference }), settled);
      await assert.rejects(management.callTool("molis_work_v1_review_decide", { database_path: databasePath, project_id: projectId, ...command }), { code: "mcp.tool_unknown" });
      assert.deepEqual(await web.submit(command), { record: decided.record, replayed: true });
      assert.deepEqual(await snapshot(), afterDecision);
    } finally { await management.close(); }
    const beforeReplay = await snapshot();
    await runtime.close();
    await host.close();
    const restarted = createMolisWorkLocalHost({ homeDirectory: directory, membersWithoutCatalog: "every shipped plugin" });
    try { assert.deepEqual(await managementGoals(restarted.actionClient(reference), projectId).invoke(goalsActions.snapshot, {}), beforeReplay); }
    finally { await restarted.close(); }
  } finally {
    await runtime.close();
    await served.close();
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

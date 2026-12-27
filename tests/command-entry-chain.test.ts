import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { managementGoals } from "./goal-management-caller.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createMolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { runV1Cli } from "@molis-ai/molis-work-app-local-host/testing";
import type { GoalEventStateView, ReportGoalEventsResult } from "@molis-ai/molis-work-plugin-goals/contract";
import { goalApplicationOf } from "./fixtures/goal-application.js";

test("actual MCP event handlers finish one Goal without the retired claim/run protocol", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-command-chain-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  // A project of the Home's catalog, made the way the app makes one: its Board is initialised, and the access settings can grant for it.
  const project = await catalog.createProject({ display_name: "真实命令链", actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
  const { database_path: databasePath, project_id: projectId } = project;
  catalog.close();
  const host = createMolisWorkLocalHost({ homeDirectory: directory, completeText: null });
  const reference = molisWorkHostProjectReference({ databasePath, projectId });
  const client = managementGoals(host.actionClient(reference), projectId);
  const runtimeHost = {
    homeDirectory: directory,
    runtimeContext: {
      runtime_id: "chain",
      stable_work_context_id: "session",
      host_declares_stable: true,
    },
  };
  const mcp = new MolisWorkServer("runtime", { databasePath, projectId, webBaseUrl: "http://127.0.0.1:4173" }, runtimeHost, host);
  // The MCP server below binds this Host to the Home, and a Home has one Host: the same Host serves the access settings the grant goes through.
  const served = await serveTestHost(null, { home: directory, host });
  try {
    await grantGoalsMcp(served, project, "runtime:chain");
    const created = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.create", {
      title: "跨入口验收", outcome: "命令迁移后仍可完成同一 Goal", idempotency_key: "create",
    }));
    const goal_id = created.goal.goal_id as string;
    await mcp.callTool("molis_work_v1_action_goals.events.configure", {
      goal_id, expected_version: 0, idempotency_key: "cfg",
      types: [{
        type_id: "result", version: 1, name: "结果", purpose: "可核对的交付",
        semantic_family: "delivery", source: { kind: "runtime", label: "命令链" },
        fields: [{ field_id: "result", name: "结果", purpose: "当前交付", format: "text", required: true }],
      }],
    });
    // The requirement is the platform's (contract-design §10).
    await host.withProject(reference, runtime => goalApplicationOf(runtime).setRequirements(projectId, goal_id, [{ requirement_id: "result", statement: "完成跨入口链" }]));
    const reportInput = {
      goal_id, idempotency_key: "report",
      events: [{
        type_id: "result", type_version: 1, title: "跨入口记录已接通",
        fields: { result: "MCP 写入、管理入口读取同一份事实" },
      }],
    };
    const reported = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.report", reportInput)) as ReportGoalEventsResult;
    assert.equal(reported.work_status, "open");
    const replay = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.report", reportInput)) as ReportGoalEventsResult;
    assert.equal(replay.replayed, true);
    assert.equal(replay.events[0]?.event_id, reported.events[0]?.event_id);

    // A board named in the arguments is dropped (W1-b): the report is the Session's own, on the project the server was opened for.
    const boarded = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.report", { ...reportInput, project_id: "another-board", idempotency_key: "named-board" })) as ReportGoalEventsResult;
    assert.equal(boarded.replayed, false);
    assert.doesNotMatch(JSON.stringify(boarded), /another-board/u);
    await assert.rejects(
      () => runV1Cli(["select-goal", "--db", databasePath, "--json", JSON.stringify({
        project_id: projectId, goal_id, actor_id: "executor", idempotency_key: "retired",
      })], { localHost: host }),
      { code: "actions.input_invalid", text_key: "workbench.cli.protocol-unknown-op", text_args: { operation: "select-goal" } },
    );

    // The MCP session's report is its own word (PWA-144): the person accepts the requirement on the platform before closing.
    await host.withProject(reference, runtime => goalApplicationOf(runtime).decide(projectId, goal_id, ["result"]));
    const ready = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView;
    await mcp.callTool("molis_work_v1_action_goals.closure.submit", {
      goal_id, idempotency_key: "close", kind: "complete",
      reason: "跨入口事件记录已核对", result: "可复核结果",
      expected_config_version: ready.config.version,
      expected_agreement_version: ready.agreement.version,
    });
    const state = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView;
    assert.equal(state.work_status, "completed");
    const final = await client.invoke(goalsActions.snapshot, {});
    assert.equal(final.goals.find((goal) => goal.goal_id === goal_id)?.title, "跨入口验收");
  } finally {
    await mcp.close();
    await served.close();
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

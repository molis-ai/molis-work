import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  goalsActions,
} from "@molis-ai/molis-work-plugin-goals";
import { managementGoals } from "./goal-management-caller.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createMolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { GoalEventStateView } from "@molis-ai/molis-work-plugin-goals/contract";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("management and MCP active Goal capabilities preserve rejection, canonical replay, current Goal state and restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-read-entry-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  // A project of the Home's catalog, made the way the app makes one: its Board is initialised, and the access settings can grant for it.
  const project = await catalog.createProject({ display_name: "原入口行为", actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
  const { database_path: databasePath, project_id: projectId } = project;
  catalog.close();
  const host = createMolisWorkLocalHost({ homeDirectory: directory, membersWithoutCatalog: "every shipped plugin", clock: () => new Date("2026-09-05T01:00:00Z") });
  const reference = molisWorkHostProjectReference({ databasePath, projectId });
  const client = managementGoals(host.actionClient(reference), projectId);
  const runtimeHost = { homeDirectory: directory, runtimeContext: { runtime_id: "codex", stable_work_context_id: "read-entry", host_declares_stable: true } };
  const management = new MolisWorkServer("management", null, null, host);
  const runtime = new MolisWorkServer("runtime", { databasePath, projectId, webBaseUrl: "https://example.com" }, runtimeHost, host);
  // The MCP server below binds this Host to the Home, and a Home has one Host: the same Host serves the access settings the grant goes through.
  const served = await serveTestHost(null, { home: directory, host });
  const snapshot = () => client.invoke(goalsActions.snapshot, {});
  // The person's own choice of the current Goal, through the management caller (the CLI's `active-goal` was removed, PEQ-15).
  const choose = (input: { goal_id: string; reason: string; idempotency_key: string }) => client.invoke(goalsActions.active, input);
  const makeIntent = (goalId: string) => ({
    idempotency_key: goalId,
    goal_id: goalId, title: goalId, outcome: "保留入口行为", why: "重组", business_logic: "通过公开入口读写",
  });
  try {
    await client.invoke(goalsActions.create, makeIntent("working"));
    await client.invoke(goalsActions.create, makeIntent("trashed-goal"));
    await host.withProject(reference, runtime => goalApplicationOf(runtime).goals.lifecycle.setTrashed(projectId, {
      goal_id: "trashed-goal", trashed: true, reason: "回收站 Goal 不能成为当前目标",
    }, { actor_id: "user", idempotency_key: "trash-working" }));
    const before = await snapshot();
    await assert.rejects(choose({ goal_id: "missing", reason: "不存在", idempotency_key: "denied-missing" }),
      (error: unknown) => error instanceof ActionError && error.code === "goals.not_found");
    await assert.rejects(choose({ goal_id: "trashed-goal", reason: "不能选择回收站", idempotency_key: "denied-trash" }),
      (error: unknown) => error instanceof ActionError && error.code === "goals.goal.trashed");
    assert.deepEqual(await snapshot(), before);
    const input = { goal_id: "working", reason: "当前工作", idempotency_key: "active-management" };
    const selected = await choose(input);
    assert.equal(selected.active_goal_id, "working");
    assert.equal((await snapshot()).board.active_goal_id, "working");
    assert.deepEqual(await choose(input), { ...selected, replayed: true });
    const request ={ database_path: databasePath, project_id: projectId,
      payload: { ...input, project_id: "forged-board", idempotency_key: "active-mcp", legacy_note: "preserved" } };
    const beforeUnbound = await snapshot();
    await assert.rejects(management.callTool("molis_work_v1_action_goals.active.set", request), { code: "mcp.tool_unknown" });
    assert.deepEqual(await snapshot(), beforeUnbound);
    await grantGoalsMcp(served, project);
    const active = { goal_id: input.goal_id, reason: input.reason, idempotency_key: "active-mcp" };
    const mcpSelected = JSON.parse(await runtime.callTool("molis_work_v1_action_goals.active.set", active));
    const afterMcp = await snapshot();
    assert.deepEqual(JSON.parse(await runtime.callTool("molis_work_v1_action_goals.active.set", active)), { ...mcpSelected, replayed: true });
    assert.deepEqual(await snapshot(), afterMcp);
    await assert.rejects(runtime.callTool("molis_work_v1_action_goals.active.set", { ...active, reason: "different reason" }), { code: "goals.request.idempotency_key_reused" });
    // Undeclared fields are dropped before the handler (W1-b): what is left is the same request, so it replays rather than selecting anew.
    for (const extra of [{ legacy_note: "unregistered field" }, { project_id: "foreign" }]) {
      assert.deepEqual(JSON.parse(await runtime.callTool("molis_work_v1_action_goals.active.set", { ...active, ...extra })), { ...mcpSelected, replayed: true });
    }
    assert.deepEqual(await snapshot(), afterMcp);
    const publicState = await managementGoals(host.actionClient(reference), projectId).invoke(goalsActions.state, { goal_id: "working" });
    const mcpState = JSON.parse(await runtime.callTool("molis_work_v1_action_goals.state.read", { goal_id: "working" })) as GoalEventStateView;
    assert.equal(publicState.work_status, "open");
    assert.equal(mcpState.work_status, publicState.work_status);
    assert.equal(mcpState.owner?.kind, publicState.owner?.kind);
    await host.close();
    const restarted = createMolisWorkLocalHost({ homeDirectory: directory, membersWithoutCatalog: "every shipped plugin" });
    try { assert.deepEqual(await managementGoals(restarted.actionClient(reference), projectId).invoke(goalsActions.snapshot, {}), afterMcp); }
    finally { await restarted.close(); }
  } finally {
    await management.close(); await runtime.close(); await served.close(); await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

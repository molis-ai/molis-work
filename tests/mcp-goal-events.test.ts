import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// R-KERNEL-OWNER-01: this refusal comes from session authorship in the Kernel; missing Runtime identity remains an MCP refusal.
import { managementGoals } from "./goal-management-caller.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import { serveTestHost, type TestHostServer } from "./fixtures/test-home.js";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { molisWorkHostProjectReference, createMolisWorkLocalHost, LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import type { GoalEventStateView, ReportGoalEventsResult } from "@molis-ai/molis-work-plugin-goals/contract";
import { GoalProjectApplication, boardSnapshot, goalApplicationFor, goalApplicationOf, partitionGoalsStoreFor } from "./fixtures/goal-application.js";

function localType() {
  return {
    type_id: "story-delivery",
    version: 1,
    name: "故事片段交付",
    purpose: "说明可以体验的片段。",
    semantic_family: "delivery",
    source: { kind: "runtime", label: "当前 Goal 局部定义" },
    fields: [
      { field_id: "piece", name: "交付了什么片段", purpose: "可体验内容", format: "text", required: true },
      { field_id: "limits", name: "已知缺口", purpose: "尚未完成的部分", format: "longtext", required: false },
    ],
  };
}

test("Runtime event tools create, configure, report and reopen without Claim or Run", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-mcp-goal-events-"));
  const homeDirectory = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const project = await catalog.createProject({ display_name: "事件闭环", actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
  catalog.close();
  const host = createMolisWorkLocalHost({ homeDirectory });
  let served: TestHostServer | undefined;
  let mcp: MolisWorkServer | undefined;
  try {
    served = await serveTestHost(null, { home: homeDirectory, host });
    await grantGoalsMcp(served, project);
    const runtimeHost = {
      homeDirectory,
      runtimeContext: {
        runtime_id: "codex",
        stable_work_context_id: "thread-events",
        host_declares_stable: true,
      },
    };
    mcp = new MolisWorkServer("runtime", {
      databasePath: project.database_path,
      projectId: project.project_id,
      webBaseUrl: "http://127.0.0.1:4173",
    }, runtimeHost, host);
    const project_id = project.project_id;
    const created = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.create", {
      title: "互动故事开场", outcome: "玩家能走进洞穴并做一次选择", idempotency_key: "intent-1",
    }));
    assert.equal(created.completion_effect, false);
    for (const field of ["definition_state", "decomposition_state", "fulfillment_state"]) {
      assert.equal(Object.hasOwn(created.goal, field), false);
    }
    assert.equal(created.goal.title, "互动故事开场");
    assert.equal(created.goal.why, undefined);
    const goal_id = created.goal.goal_id as string;
    const createdState = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView;
    assert.equal(createdState.intent.source_kind, "runtime");
    const replayed = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.create", {
      title: "互动故事开场", outcome: "玩家能走进洞穴并做一次选择", idempotency_key: "intent-1",
    }));
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.goal.goal_id, goal_id);
    assert.equal(replayed.observed_event_cursor, created.observed_event_cursor);

    const configured = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.configure", {
      goal_id, idempotency_key: "cfg-1", types: [localType()],
    }));
    assert.equal(configured.replayed, false);
    assert.equal(configured.config.version, 1);
    assert.equal(configured.config.types[0]?.type_id, "story-delivery");

    const reported = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.report", {
      goal_id, idempotency_key: "report-1",
      events: [{
        type_id: "story-delivery", type_version: 1, title: "做出了开场片段",
        fields: { piece: "开场洞穴", limits: "还没有第二幕" },
      }],
    })) as ReportGoalEventsResult;
    assert.equal(reported.replayed, false);
    assert.equal(reported.events.length, 1);
    assert.equal(reported.events[0]?.kind, "report");
    assert.equal(reported.events[0]?.payload.piece, "开场洞穴");
    assert.equal(reported.events[0]?.actor_kind, "runtime");
    assert.match(reported.events[0]?.actor_id ?? "", /^runtime:codex:thread-events$/);
    assert.equal(reported.work_status, "open");
    assert.equal(reported.can_record, true);
    assert.equal(reported.completion_effect, false);
    assert.ok(reported.goal_event_cursor >= reported.events[0]!.journal_seq);

    const retry = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.report", {
      goal_id, idempotency_key: "report-1",
      events: [{
        type_id: "story-delivery", type_version: 1, title: "做出了开场片段",
        fields: { piece: "开场洞穴", limits: "还没有第二幕" },
      }],
    })) as ReportGoalEventsResult;
    assert.equal(retry.replayed, true);
    assert.equal(retry.events[0]?.event_id, reported.events[0]?.event_id);
    assert.equal(retry.work_status, "open");

    const state = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView;
    assert.equal(state.owner?.kind, "event_work");
    assert.equal("protocol" in state, false);
    assert.equal(state.completion_effect, false);
    assert.equal(state.recorded_not_completed, true);
    assert.equal(state.latest_reports[0]?.event_id, reported.events[0]?.event_id);
    assert.equal(state.config.types.length, 1);

    const listed = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.list", { goal_id }));
    assert.deepEqual(listed.events.map((item: { kind: string }) => item.kind), ["system", "configuration", "report"]);
    assert.equal(listed.events[0]?.kind, "system");
    assert.equal(listed.events[0]?.payload.operation, "intent_created");
    assert.equal(listed.events[0]?.payload.source_kind, "runtime");
    assert.equal(listed.events[1]?.kind, "configuration");
    assert.equal(listed.events[1]?.payload.config_version, 1);
    assert.ok(Array.isArray(listed.events[1]?.payload.types));
    const read = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.read", {
      goal_id, event_id: reported.events[0]!.event_id,
    }));
    assert.equal(read.kind, "report");
    assert.equal(read.payload.piece, "开场洞穴");

    const snapshot = await managementGoals(host.actionClient(molisWorkHostProjectReference({
      databasePath: project.database_path, projectId: project.project_id,
    }), false), project_id).invoke(goalsActions.snapshot, {});
    assert.equal("claims" in snapshot || "runs" in snapshot, false, "the retired claim/run protocol has no state");

    await mcp.close();
    mcp = new MolisWorkServer("runtime", {
      databasePath: project.database_path,
      projectId: project.project_id,
      webBaseUrl: "http://127.0.0.1:4173",
    }, runtimeHost, host);
    const reopened = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView;
    assert.equal(reopened.config.version, 1);
    assert.equal(reopened.latest_reports[0]?.title, "做出了开场片段");
    const oldBody = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.read", {
      goal_id, event_id: reported.events[0]!.event_id,
    }));
    assert.equal(oldBody.payload.piece, "开场洞穴");
    assert.equal(oldBody.type.version, 1);

    const v2 = structuredClone(localType());
    v2.version = 2;
    v2.fields.push({
      field_id: "entry", name: "怎样体验", purpose: "从哪里开始", format: "text", required: false,
    });
    await mcp.callTool("molis_work_v1_action_goals.events.configure", {
      goal_id, idempotency_key: "cfg-2", types: [v2],
    });
    const stillOld = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.read", {
      goal_id, event_id: reported.events[0]!.event_id,
    }));
    assert.equal(stillOld.type.version, 1);
    assert.equal(stillOld.payload.entry, undefined);

    const beforeInvalid = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.list", { goal_id }));
    await assert.rejects(
      () => mcp!.callTool("molis_work_v1_action_goals.events.report", {
        goal_id, idempotency_key: "bad-batch",
        events: [
          { type_id: "story-delivery", type_version: 1, title: "合法", fields: { piece: "仍应回滚" } },
          { type_id: "story-delivery", type_version: 1, title: "缺字段", fields: {} },
        ],
      }),
      (error: unknown) => error instanceof ActionError && error.code === "goals.event_report.missing_required_field",
    );
    const afterInvalid = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.list", { goal_id }));
    assert.equal(afterInvalid.events.length, beforeInvalid.events.length);

    const beforeReject = afterInvalid.events.length;
    // A board, a database path, a claimed kind or a claimed actor in the arguments is dropped before Goals sees the call (W1-b): each
    // write is the Session's own, on this project's Goal, and none of those values is kept anywhere.
    const report = "molis_work_v1_action_goals.events.report";
    for (const extra of [{ project_id: "other-board", idempotency_key: "cross-board" }, { database_path: "/tmp/not-this.db", idempotency_key: "override-db" },
      { actor_kind: "user", idempotency_key: "fake-user" }]) {
      const written = JSON.parse(await mcp.callTool(report, { goal_id, ...extra,
        events: [{ type_id: "story-delivery", type_version: 1, title: extra.idempotency_key, fields: { piece: "写在本目标" } }] })) as ReportGoalEventsResult;
      assert.equal(written.events.length, 1, extra.idempotency_key);
      // Each written event is on this project's Goal and is the Session's own: its actor and kind, never the claimed ones.
      const [row] = written.events;
      assert.deepEqual([row!.project_id, row!.goal_id, row!.actor_id, row!.actor_kind], [project_id, goal_id, reported.events[0]!.actor_id, "runtime"], extra.idempotency_key);
      const stored = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.read", { goal_id, event_id: row!.event_id }));
      assert.deepEqual([stored.project_id, stored.goal_id, stored.actor_id, stored.actor_kind], [project_id, goal_id, reported.events[0]!.actor_id, "runtime"], `${extra.idempotency_key} as stored`);
    }
    const madeByClaim = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.create", { title: "伪造身份", idempotency_key: "fake-actor", actor_id: "user-admin" }));
    assert.doesNotMatch(JSON.stringify(madeByClaim), /user-admin/u);
    const madeGoal = madeByClaim.goal.goal_id as string;
    const madeEvents = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.list", { goal_id: madeGoal })).events as Array<{ project_id: string; actor_id: string }>;
    assert.ok(madeEvents.length > 0 && madeEvents.every(event => event.project_id === project_id && event.actor_id === reported.events[0]!.actor_id), "a Goal created claiming another actor is the Session's");
    for (const extra of [{ project_id }, { project_id: null }]) {
      const read = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id, ...extra }));
      assert.deepEqual(read, JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })), JSON.stringify(extra));
    }
    await mcp.callTool("molis_work_v1_action_goals.note", { goal_id, body: "覆盖身份", idempotency_key: "note-undef", actor_id: undefined });
    const afterReject = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.list", { goal_id }));
    assert.ok(afterReject.events.length > beforeReject);
    assert.doesNotMatch(JSON.stringify(afterReject), /other-board|not-this\.db|user-admin|"actor_kind":"user"/u);

    const persisted = await managementGoals(host.actionClient(molisWorkHostProjectReference({
      databasePath: project.database_path, projectId: project.project_id,
    }), false), project_id).invoke(goalsActions.snapshot, {});
    assert.equal("claims" in persisted || "runs" in persisted, false, "the retired claim/run protocol has no state");
  } finally {
    await mcp?.close();
    await served?.close();
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});


test("missing stable Session identity rejects event writes with no Goal or event side effects", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-mcp-event-identity-"));
  const homeDirectory = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const project = await catalog.createProject({ display_name: "身份拒绝", actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
  catalog.close();
  const host = createMolisWorkLocalHost({ homeDirectory });
  let served: TestHostServer | undefined;
  let mcp: MolisWorkServer | undefined;
  try {
    served = await serveTestHost(null, { home: homeDirectory, host });
    await grantGoalsMcp(served, project);
    const reference = molisWorkHostProjectReference({
      databasePath: project.database_path, projectId: project.project_id,
    });
    const before = await managementGoals(host.actionClient(reference), project.project_id).invoke(goalsActions.snapshot, {});
    mcp = new MolisWorkServer("runtime", {
      databasePath: project.database_path, projectId: project.project_id,
      webBaseUrl: "http://127.0.0.1:4173",
    }, {
      homeDirectory,
      runtimeContext: { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false },
    }, host);
    await assert.rejects(
      () => mcp!.callTool("molis_work_v1_action_goals.create", {
        title: "不应写入", idempotency_key: "missing-session",
      }),
      (error: unknown) => error instanceof ActionError
        && error.code === "kernel.runtime_identity_missing" && error.kind === "invalid"
        && error.text_key === "workbench.kernel.error.session-required",
    );
    const after = await managementGoals(host.actionClient(reference), project.project_id).invoke(goalsActions.snapshot, {});
    assert.equal(after.goals.length, before.goals.length);
    assert.deepEqual(after.goals.map((goal) => goal.goal_id), before.goals.map((goal) => goal.goal_id));

    await mcp.close();
    mcp = new MolisWorkServer("runtime", {
      databasePath: project.database_path, projectId: project.project_id,
      webBaseUrl: "http://127.0.0.1:4173",
    }, {
      homeDirectory,
      nativeRuntimeSessionId: "native-session",
      runtimeContext: { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false },
    }, host);
    const created = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.create", {
      title: "稳定 native Session", idempotency_key: "native-session-intent",
    }));
    assert.equal(created.goal.title, "稳定 native Session");
    assert.match(JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.configure", {
      goal_id: created.goal.goal_id, idempotency_key: "native-cfg",
      types: [localType()],
    })).config.updated_by, /^runtime:codex:native-session$/);
  } finally {
    await mcp?.close();
    await served?.close();
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});


test("Runtime MCP create persists runtime source, complete cursor and rejects caller channels", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-mcp-create-source-"));
  const homeDirectory = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const project = await catalog.createProject({ display_name: "创建来源", actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
  catalog.close();
  let host = createMolisWorkLocalHost({ homeDirectory });
  let served: TestHostServer | undefined;
  let mcp: MolisWorkServer | undefined;
  let store: LocalProjectDatabase | undefined;
  try {
    served = await serveTestHost(null, { home: homeDirectory, host });
    await grantGoalsMcp(served, project);
    const runtimeHost = {
      homeDirectory,
      runtimeContext: {
        runtime_id: "codex",
        stable_work_context_id: "thread-source",
        host_declares_stable: true,
      },
    };
    mcp = new MolisWorkServer("runtime", {
      databasePath: project.database_path,
      projectId: project.project_id,
      webBaseUrl: "http://127.0.0.1:4173",
    }, runtimeHost, host);
    store = new LocalProjectDatabase(project.database_path);
    const project_id = project.project_id;
    const call = async (name: string, input: Record<string, unknown>) =>
      JSON.parse(await mcp!.callTool(`molis_work_v1_action_${name}`, { ...input }));
    const parent = await call("goals.create", { title: "用户购买结果", goal_id: "SOURCE-PARENT", idempotency_key: "source-parent" });
    const dependency = await call("goals.create", { title: "实际付款", goal_id: "SOURCE-DEPENDENCY", idempotency_key: "source-dependency" });
    const input = {
      title: "订单收据",
      goal_id: "SOURCE-CHILD",
      outcome: "收据可读",
      requirements: [{ statement: "包含真实付款金额" }],
      parent_goal_id: parent.goal.goal_id,
      dependency_goal_ids: [dependency.goal.goal_id],
      idempotency_key: "source-child",
    };
    const created = await call("goals.create", input);
    const state = await call("goals.state.read", { goal_id: created.goal.goal_id }) as GoalEventStateView;
    assert.equal(state.intent.source_kind, "runtime");
    for (const field of ["definition_state", "decomposition_state", "fulfillment_state"]) {
      assert.equal(Object.hasOwn(created.goal, field), false);
    }
    const goalsDb = (partitionGoalsStoreFor(store) ?? store).db;
    const finalCursor = Number((goalsDb.prepare("SELECT MAX(seq) AS n FROM events WHERE project_id=?").get(project_id) as { n: number }).n);
    assert.equal(created.observed_event_cursor, finalCursor);
    // Goals hung the requirement on the platform after the write; its words are the platform's (contract-design §10).
    assert.deepEqual(state.requirements.map((item) => item.origin?.kind), ["create_input"]);
    assert.deepEqual(goalApplicationFor(store).acceptanceView(project_id, created.goal.goal_id).requirements.map((item) => item.statement), ["包含真实付款金额"]);
    assert.equal(boardSnapshot(store, project_id).relations.filter((relation) => relation.from_goal_id === created.goal.goal_id).length, 2);
    const replay = await call("goals.create", input);
    assert.equal(replay.replayed, true);
    assert.equal(replay.observed_event_cursor, created.observed_event_cursor);
    assert.equal(replay.goal.goal_id, created.goal.goal_id);
    // Naming its own channel is not a forgery; any other channel is refused before anything is written.
    assert.equal((await call("goals.create", { title: "自报来源", goal_id: "SELF-RUNTIME", source_kind: "runtime", idempotency_key: "self-runtime" })).goal.goal_id, "SELF-RUNTIME");
    const before = boardSnapshot(store, project_id);
    for (const source_kind of ["web", "onboarding", "tree"]) {
      await assert.rejects(
        () => call("goals.create", {
          title: "伪造入口来源", goal_id: `FORGED-${source_kind}`, source_kind, idempotency_key: `forged-${source_kind}`,
        }),
        // Only the person names how a Goal came in; a Runtime's Goals are always `runtime`.
        { code: "actions.input_invalid", text_key: "goals.error.creation-channel-person-only" },
      );
    }
    assert.deepEqual(boardSnapshot(store, project_id), before);
    const app = new GoalProjectApplication(store);
    for (let index = 0; index < 45; index++) {
      app.goalEvents.recordNote({
        project_id,
        goal_id: created.goal.goal_id,
        actor_id: "runtime:codex:thread-source",
        actor_kind: "runtime",
        body: `真实后续核对 ${index + 1}`,
        idempotency_key: `source-after-${index}`,
      });
    }
    assert.equal((await call("goals.state.read", { goal_id: created.goal.goal_id })).intent.source_kind, "runtime");
    await mcp.close();
    await served?.close();
    served = undefined;
    await host.close();
    store.close();
    host = createMolisWorkLocalHost({ homeDirectory });
    mcp = new MolisWorkServer("runtime", {
      databasePath: project.database_path,
      projectId: project.project_id,
      webBaseUrl: "http://127.0.0.1:4173",
    }, runtimeHost, host);
    store = new LocalProjectDatabase(project.database_path);
    const reopened = await call("goals.state.read", { goal_id: created.goal.goal_id }) as GoalEventStateView;
    assert.equal(reopened.intent.source_kind, "runtime");
    const restartedReplay = await call("goals.create", input);
    assert.equal(restartedReplay.replayed, true);
    assert.equal(restartedReplay.observed_event_cursor, created.observed_event_cursor);
    assert.equal(boardSnapshot(store, project_id).goals.length, 4, "parent, dependency, the child and the self-declared Runtime Goal");
  } finally {
    await mcp?.close();
    await served?.close();
    await host.close();
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("no-config note and combined report progress persist; implicit focus, illegal progress and missing resume reason do not write; completed resume needs a first agreed outcome", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-mcp-note-resume-"));
  const homeDirectory = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const project = await catalog.createProject({ display_name: "笔记继续", actor_id: "user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
  catalog.close();
  const host = createMolisWorkLocalHost({ homeDirectory });
  let served: TestHostServer | undefined;
  let mcp: MolisWorkServer | undefined;
  try {
    served = await serveTestHost(null, { home: homeDirectory, host });
    await grantGoalsMcp(served, project);
    mcp = new MolisWorkServer("runtime", {
      databasePath: project.database_path, projectId: project.project_id,
      webBaseUrl: "http://127.0.0.1:4173",
    }, {
      homeDirectory,
      runtimeContext: { runtime_id: "codex", stable_work_context_id: "thread-note", host_declares_stable: true },
    }, host);
    const created = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.create", {
      title: "无类型笔记", outcome: "玩家能走完开场", idempotency_key: "note-intent",
    }));
    const goal_id = created.goal.goal_id as string;
    assert.equal((JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView).config.types.length, 0);
    const note = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.note", {
      goal_id, body: "先记下已核对的流程", idempotency_key: "note-1",
    }));
    assert.equal(note.recorded, true);
    const replayNote = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.note", {
      goal_id, body: "先记下已核对的流程", idempotency_key: "note-1",
    }));
    assert.equal(replayNote.replayed, true);
    assert.equal(replayNote.event_id, note.event_id);
    assert.equal((JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView).config.types.length, 0);
    await assert.rejects(
      () => mcp!.callTool("molis_work_v1_action_goals.note", { body: "不能靠焦点", idempotency_key: "implicit-focus" }),
      { code: "actions.input_invalid" },
    );

    await mcp.callTool("molis_work_v1_action_goals.events.configure", {
      goal_id, idempotency_key: "note-cfg", types: [localType()],
    });
    // The requirement is the platform's (contract-design §10).
    const projectRef = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
    await host.withProject(projectRef, runtime => goalApplicationOf(runtime).setRequirements(project.project_id, goal_id, [{ requirement_id: "ready", statement: "开场可玩" }]));
    const batch = {
      goal_id, idempotency_key: "note-report",
      events: [{
        type_id: "story-delivery", type_version: 1, title: "开场", fields: { piece: "洞穴" },
      }],
      progress: { summary: "开场可玩", next_step: "等确认" },
    };
    const reported = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.report", batch)) as ReportGoalEventsResult;
    assert.equal(reported.progress_summary?.summary, "开场可玩");
    assert.equal(reported.progress_summary?.stale, false);
    assert.ok(reported.goal_event_cursor > reported.events[0]!.journal_seq);
    await assert.rejects(
      () => mcp!.callTool("molis_work_v1_action_goals.events.report", { ...batch, progress: { summary: "不同进展" } }),
      (error: unknown) => error instanceof ActionError && error.code === "goals.request.idempotency_key_reused"
        && error.text_key === "goals.error.request.idempotency-key-reused",
    );
    const prior = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.list", { goal_id, limit: 100 }));
    // A field the progress does not declare is dropped before Goals sees the call (W1-b): the report and its progress are written as declared.
    const kept = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.report", {
      goal_id, idempotency_key: "bad-progress",
      events: [{ type_id: "story-delivery", type_version: 1, title: "进展带多余字段", fields: { piece: "x" } }],
      progress: { summary: "多余字段被丢掉", extra: true },
    }));
    assert.doesNotMatch(JSON.stringify(kept), /"extra"/u);
    assert.ok(JSON.parse(await mcp.callTool("molis_work_v1_action_goals.events.list", { goal_id, limit: 100 })).events.length > prior.events.length);

    // The session's report is its own word (PWA-144): the person accepts the requirement on the platform before closing.
    await host.withProject(projectRef, runtime => goalApplicationOf(runtime).decide(project.project_id, goal_id, ["ready"]));
    const ready = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView;
    const closed = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.closure.submit", {
      goal_id, idempotency_key: "note-close", kind: "complete",
      reason: "开场可用", result: "可玩",
      expected_config_version: ready.config.version,
      expected_agreement_version: ready.agreement.version,
    }));
    assert.equal(closed.completion_applied, true);
    await mcp.callTool("molis_work_v1_action_goals.note", { goal_id, body: "完成后的历史补充", idempotency_key: "history-note" });
    assert.equal((JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView).work_status, "completed");
    // Decision 70 (b2-bp-goals dc212537ec): resume reason is optional; omitting reason still explicitly resumes work.
    const resume = { goal_id, idempotency_key: "resume-done" };
    const resumed = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.work.resume", resume));
    assert.equal(resumed.work_status, "open");
    const replayResume = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.work.resume", resume));
    assert.equal(replayResume.replayed, true);
    assert.equal(replayResume.event_id, resumed.event_id);
    const openBefore = JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView;
    await assert.rejects(
      () => mcp!.callTool("molis_work_v1_action_goals.work.resume", { goal_id, reason: "已在进行", idempotency_key: "resume-open" }),
      (error: unknown) => error instanceof ActionError && error.code === "goals.event_resume.already_open",
    );
    assert.equal((JSON.parse(await mcp.callTool("molis_work_v1_action_goals.state.read", { goal_id })) as GoalEventStateView).goal_event_cursor, openBefore.goal_event_cursor);
  } finally {
    await mcp?.close();
    await served?.close();
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Runtime public JSON-RPC binds, records current events, and replays the same keys after restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-runtime-skill-"));
  const host = {
    homeDirectory: join(directory, "home"),
    runtimeContext: {
      runtime_id: "codex",
      stable_work_context_id: "skill-session",
      host_declares_stable: true,
      workspace: { canonical_path: realpathSync(directory), realpath_verified: true },
    },
  } satisfies MolisWorkRuntimeContextHost;
  let server = new MolisWorkServer("runtime", null, host);
  let requestId = 0;
  async function wire(name: string, args: object) {
    const response = await server.handleMessage({
      jsonrpc: "2.0", id: ++requestId, method: "tools/call",
      params: { name: name.startsWith("context_") ? `molis_work_v1_${name}` : `molis_work_v1_action_${name}`, arguments: args, _meta: { threadId: "skill-session" } },
    });
    return response!.result as { isError: boolean; content: Array<{ text: string }> };
  }
  async function call<T>(name: string, args: object): Promise<T> {
    const result = await wire(name, args);
    assert.equal(result.isError, false, result.content[0]!.text);
    return JSON.parse(result.content[0]!.text) as T;
  }
  try {
    assert.equal((await call<{ status: string }>("context_resolve", {})).status, "unbound");
    const connected = await call<{ connection: { project_id: string }; status: string }>("context_create_and_bind", {
      display_name: "协议验证项目", idempotency_key: "create-project",
    });
    assert.equal(connected.status, "bound");
    assert.ok(connected.connection.project_id);
    await server.close();
    const grantedProject = await withMolisWorkProjectCatalog({ homeDirectory: host.homeDirectory }, permissionsCatalog => {
      // The connection tools take no actor: the Host records the MCP client and the Runtime Session of the call.
      assert.deepEqual(permissionsCatalog.listRuntimeContextBindingEvents(host.runtimeContext).map((event) => [event.type, event.actor_id]), [["context.bound", "runtime:codex:skill-session"]]);
      permissionsCatalog.addProjectPlugin({ project_id: connected.connection.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" });
      return permissionsCatalog.getProject(connected.connection.project_id);
    });
    // The MCP process is stopped while the person saves its grant, then reconnects to the same Home.
    await grantGoalsMcp(host.homeDirectory, grantedProject);
    server = new MolisWorkServer("runtime", null, host);
    assert.equal((await call<{ status: string }>("context_resolve", {})).status, "bound");
    const created = await call<{ goal: { goal_id: string }; replayed: boolean }>("goals.create", {
      goal_id: "skill-goal", title: "交付一份可读取的结果说明", outcome: "用户可以读取完整说明",
      idempotency_key: "start",
    });
    assert.equal(created.replayed, false);
    const note = await call<{ recorded: boolean; event_id: string }>("goals.note", {
      goal_id: created.goal.goal_id, body: "只交付这份说明，不加其他功能", idempotency_key: "note",
    });
    assert.equal(note.recorded, true);
    await server.close();
    server = new MolisWorkServer("runtime", null, host);
    assert.equal((await call<{ status: string }>("context_resolve", {})).status, "bound");
    const replayedIntent = await call<{ replayed: boolean; goal: { goal_id: string } }>("goals.create", {
      goal_id: "skill-goal", title: "交付一份可读取的结果说明", outcome: "用户可以读取完整说明",
      idempotency_key: "start",
    });
    assert.equal(replayedIntent.replayed, true);
    assert.equal(replayedIntent.goal.goal_id, created.goal.goal_id);
    const replayedNote = await call<{ replayed: boolean; event_id: string }>("goals.note", {
      goal_id: created.goal.goal_id, body: "只交付这份说明，不加其他功能", idempotency_key: "note",
    });
    assert.equal(replayedNote.replayed, true);
    assert.equal(replayedNote.event_id, note.event_id);
    const state = await call<{ work_status: string }>("goals.state.read", { goal_id: created.goal.goal_id });
    assert.equal(state.work_status, "open");
    await server.close();
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: host.homeDirectory });
    try {
      const project = catalog.listProjects().find((item) => item.project_id === connected.connection.project_id);
      assert.ok(project, "created project must resolve through the returned connection/catalog");
      const store = new LocalProjectDatabase(project.database_path);
      try {
        const snapshot = boardSnapshot(store, project.project_id);
        assert.equal(snapshot.goals.filter((item) => item.goal_id === created.goal.goal_id).length, 1);
        assert.equal("claims" in snapshot || "runs" in snapshot, false, "the retired claim/run protocol has no state");
        const notes = new GoalProjectApplication(store).goalEvents.listEvents(project.project_id, created.goal.goal_id).events.filter(
          (item) => item.kind === "system" && item.payload.operation === "observation_note",
        );
        assert.equal(notes.length, 1);
        assert.equal((notes[0]!.payload as { body: string }).body, "只交付这份说明，不加其他功能");
      } finally { store.close(); }
    } finally { catalog.close(); }
  } finally { await server.close(); rmSync(directory, { recursive: true, force: true }); }
});

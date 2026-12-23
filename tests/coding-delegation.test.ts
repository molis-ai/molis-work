import assert from "node:assert/strict";
import test from "node:test";

import { CODING_DATABASE, CodingSessionStore, codingAgentManifest, projectCheckpoints, projectSubagents } from "@molis-ai/molis-work-plugin-coding";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import {
  agentHostCapabilities as agent,
  type AgentCheckpoint,
  type AgentSubagentView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingFixtureRoutes as codingRoutes } from "./fixtures/coding-surface.js";
import { noEffect } from "./fixtures/coding-sessions.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { projectDirectories } from "./fixtures/plugin-actions.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { rethrowIfCancelled, rethrowIfCancelledOrDenied } from "../plugins/native/coding/dist/errors.js";

let restoreText: (() => void) | undefined;
test.before(() => { restoreText = installTextForTest({ locale: "zh", packs: chinesePagePacks("coding") }); });
test.after(() => { restoreText?.(); });

/** 执行终态归运行时，验收判断归插件——两者不能混。 */

const children: AgentSubagentView[] = [
  { subagent_id: "c1", parent_run: { run_id: "r", session_id: "s" }, role_id: "reader", execution: "read-only", task: "归类错误码", state: "completed", result: "三种", workspace_path: null },
  { subagent_id: "c2", parent_run: { run_id: "r", session_id: "s" }, role_id: "reader", execution: "read-only", task: "比对反馈", state: "running", result: null, workspace_path: null },
  { subagent_id: "c3", parent_run: { run_id: "r", session_id: "s" }, role_id: "reader", execution: "read-only", task: "查日志", state: "failed", result: null, workspace_path: null },
];

test("跑完 ≠ 验收通过：完成但没人判过的会被数出来", () => {
  const view = projectSubagents({ support: "supported", children, verdicts: {} });
  assert.equal(view.awaiting_acceptance, 1, "c1 跑完了但没人说好不好");
  assert.equal(view.rows.find((row) => row.subagent_id === "c1")?.acceptance, undefined);
  // 失败的不算「等验收」——它已经有结论了
  assert.equal(view.rows.find((row) => row.subagent_id === "c3")?.state, "failed");
});

test("用户的判断存在插件这边，不改运行时报的状态", () => {
  const view = projectSubagents({
    support: "supported", children,
    verdicts: { c1: { status: "needs-work", notes: "漏了端口占用那种" } },
  });
  const row = view.rows.find((entry) => entry.subagent_id === "c1");
  assert.equal(row?.acceptance, "needs-work");
  assert.equal(row?.acceptance_notes, "漏了端口占用那种");
  assert.equal(row?.state, "completed", "判成需返工，不会把运行时的「已完成」改掉");
  assert.equal(view.awaiting_acceptance, 0, "判过了就不再等");
});

test("只有还在跑的子代理能被取消", () => {
  const view = projectSubagents({ support: "supported", children, verdicts: {} });
  assert.equal(view.rows.find((row) => row.subagent_id === "c2")?.can_cancel, true);
  assert.equal(view.rows.find((row) => row.subagent_id === "c1")?.can_cancel, false);
  assert.equal(view.rows.find((row) => row.subagent_id === "c3")?.can_cancel, false);
});

test("运行时不支持子代理时如实说明", () => {
  const view = projectSubagents({ support: "unsupported", children, verdicts: {} });
  assert.equal(view.available, false);
  assert.match(view.unavailable_reason ?? "", /不支持子代理/);
  assert.deepEqual(view.rows, []);
});

const checkpoints: AgentCheckpoint[] = [
  { checkpoint_id: "cp1", session_id: "s", label: "改重试之前", created_at: "2026-09-19T14:00:00Z" },
  { checkpoint_id: "cp2", session_id: "s", label: "改文案之前", created_at: "2026-09-19T15:00:00Z" },
];

test("这一轮还在跑时不能回退——不能在 agent 脚下抽地板", () => {
  const view = projectCheckpoints({
    support: "supported", items: checkpoints, restored: [], run_in_flight: true,
  });
  assert.equal(view.can_rewind, false);
  assert.match(view.blocked_reason ?? "", /还在跑/);
  assert.equal(view.items.length, 2, "不能回退不等于看不到");
});

test("跑完之后可以回退，已回退过的会标出来", () => {
  const view = projectCheckpoints({
    support: "supported", items: checkpoints, restored: ["cp1"], run_in_flight: false,
  });
  assert.equal(view.can_rewind, true);
  assert.equal(view.phase, "ready");
  assert.equal(view.items.find((item) => item.checkpoint_id === "cp1")?.restored, true);
  assert.equal(view.items.find((item) => item.checkpoint_id === "cp2")?.restored, false);
});

test("一个检查点都没有时说清楚，而不是给个能点的空按钮", () => {
  const view = projectCheckpoints({
    support: "supported", items: [], restored: [], run_in_flight: false,
  });
  assert.equal(view.phase, "empty");
  assert.equal(view.can_rewind, false);
  assert.match(view.blocked_reason ?? "", /还没有检查点/);
});

test("运行时不支持检查点时如实说明", () => {
  const view = projectCheckpoints({
    support: "unsupported", items: checkpoints, restored: [], run_in_flight: false,
  });
  assert.equal(view.phase, "unavailable");
  assert.match(view.unavailable_reason ?? "", /不支持检查点/);
  assert.deepEqual(view.items, []);
});

test("P1-53: GET /delegations performs zero actOnPeopleMessage writes even when a delegation target is missing", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  const sessions = new CodingSessionStore(db);
  const at = "2026-09-20T00:00:00Z";
  await sessions.create(noEffect, { project_id: "board", session_id: "sender", title: "sender", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "sender", "rt-sender", at);
  let actCalls = 0;
  const context = {
    project_id: "board",
    plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    services: {
      storage: { get: () => null },
      artifacts: { listConsumable: () => [], read: () => null },
      actions: {
        invoke: async (definition: { capability_id: string }) => {
          if (definition.capability_id === agent.actOnPeopleMessage.capability_id) {
            actCalls++;
            throw new Error("GET /delegations must never call actOnPeopleMessage");
          }
          if (definition.capability_id === agent.readMessages.capability_id) {
            return [{
              message_id: "m-gone",
              audience: "people",
              kind: "request",
              from_session: "rt-sender",
              to_session: "rt-missing",
              from_title: "sender",
              to_title: "missing",
              body: JSON.stringify({ title: "Orphan", task: "Task" }),
              state: "delivered",
              sent_at_ms: Date.parse(at),
              history: [],
              attachments: [],
            }];
          }
          return [];
        },
      },
    },
  } as unknown as PluginStartContext;
  const route = codingRoutes(context, sessions).find(item => item.route_id === "coding.delegations")!;
  const response = await route.handle({ method: "GET", params: { sessionId: "sender" } } as unknown as PluginRouteRequest);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(actCalls, 0);
  const outgoing = (response.body as { outgoing: Array<{ delegation_id: string; to_session: string | null; to: unknown }> }).outgoing;
  assert.equal(outgoing.length, 1);
  assert.deepEqual([outgoing[0]!.delegation_id, outgoing[0]!.to_session, outgoing[0]!.to], ["m-gone", null, null]);
});

test("P1-53: cancellation and authority-revocation helpers rethrow raw AbortError and cross-realm denials", () => {
  for (const [error, matcher] of [
    [Object.assign(new Error("aborted"), { name: "AbortError" }), { name: "AbortError" }],
    [Object.assign(new Error("abort code"), { code: "ABORT_ERR" }), { code: "ABORT_ERR" }],
    [Object.assign(new Error("cross-realm revoked"), { code: "actions.authority_revoked" }), { code: "actions.authority_revoked" }],
    [Object.assign(new Error("cross-realm stopped"), { code: "actions.provider_stopped" }), { code: "actions.provider_stopped" }],
    [new Error("wrapped", { cause: Object.assign(new Error("inner"), { code: "actions.cancelled" }) }), { message: "wrapped" }],
  ] as const) {
    assert.throws(() => rethrowIfCancelled(error), matcher);
    assert.throws(() => rethrowIfCancelledOrDenied(error), matcher);
  }
  const forbidden = new ActionError("actions.forbidden", "denied", { text_key: "" });
  assert.doesNotThrow(() => rethrowIfCancelled(forbidden));
  assert.throws(() => rethrowIfCancelledOrDenied(forbidden), { code: "actions.forbidden" });
  const crossRealmForbidden = Object.assign(new Error("cross-realm"), { code: "actions.plugin_permission" });
  assert.throws(() => rethrowIfCancelledOrDenied(crossRealmForbidden), { code: "actions.plugin_permission" });
  assert.doesNotThrow(() => rethrowIfCancelledOrDenied(new Error("ordinary failure")));
});

test("P1-54: POST /delegations keeps a 120,000-character task whole without a 100k business cap", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  const sessions = new CodingSessionStore(db);
  const at = "2026-09-20T00:00:00Z";
  await sessions.create(noEffect, { project_id: "board", session_id: "sender", title: "sender", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "sender", "rt-sender", at);
  let sentBody = "";
  const context = {
    project_id: "board",
    plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    services: {
      storage: { get: () => null, set: () => {} },
      actions: {
        invoke: async (definition: { capability_id: string }, args: unknown[]) => {
          if (definition.capability_id === agent.listRuntimes.capability_id) return [{ runtime_id: "prologue", capabilities: { "session.message": "supported" } }];
          if (definition.capability_id === projectDirectoryActions.get.capability_id) return projectDirectories("board", [{ workspace_id: "w1", canonical_path: "/repo" }]);
          if (definition.capability_id === agent.readMessages.capability_id) return [];
          if (definition.capability_id === agent.createSession.capability_id) return { runtime_id: "prologue", session_id: "rt-target" };
          if (definition.capability_id === agent.sendPeopleMessage.capability_id) {
            const payload = args[1] as { body: string };
            sentBody = payload.body;
            return { message_id: "m1", audience: "people", kind: "request", from_session: "rt-sender", to_session: "rt-target", from_title: "", to_title: "", body: payload.body, state: "queued", sent_at_ms: Date.parse(at), history: [], attachments: [] };
          }
          if (definition.capability_id === agent.actOnPeopleMessage.capability_id) {
            return { message_id: "m1", audience: "people", kind: "request", from_session: "rt-sender", to_session: "rt-target", from_title: "", to_title: "", body: sentBody, state: "delivered", sent_at_ms: Date.parse(at), history: [], attachments: [] };
          }
          return [];
        },
      },
    },
  } as unknown as PluginStartContext;
  const route = codingRoutes(context, sessions).find(item => item.route_id === "coding.delegate")!;
  const longTask = "a".repeat(120_000);
  const response = await route.handle({ method: "POST", params: { sessionId: "sender" }, body: { title: "Long", task: longTask } } as unknown as PluginRouteRequest);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const createdId = (response.body as { session: { session_id: string } }).session.session_id;
  assert.equal(sessions.inputs.read(createdId).draft.length, 120_000);
  assert.equal((JSON.parse(sentBody) as { task: string }).task, longTask);
});

test("P1-93: Coding unknown-window compaction threshold is nine tenths of the assumed window, like the rest", () => {
  assert.equal(codingAgentManifest.compaction?.above_tokens, 108_000);
  assert.equal(codingAgentManifest.compaction?.window_ratio, 0.9);
});

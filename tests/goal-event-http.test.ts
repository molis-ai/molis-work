import { readGoalDocument, readGoalPage } from "./fixtures/goals-stage.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { goalsActions, hostEventDecisionAuthority } from "@molis-ai/molis-work-plugin-goals";
import { GoalProjectApplication, goalApplicationOf, boardSnapshot } from "./fixtures/goal-application.js";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { prepareWebReview, webGoalReviews } from "./fixtures/project-review-entry.js";
import { pageText } from "./fixtures/page-text.js";

test("HTTP event APIs persist intent, blank planning, typed reports, decisions and closure through SQLite restart", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init" });
  const created = app.goalEvents.createIntent({
    project_id: BOARD, title: "空白互动故事", outcome: "一段可玩片段", actor_id: "web-user",
    actor_kind: "user", idempotency_key: "intent-1",
  });
  const goalId = created.goal.goal_id;
  const blank = app.goalEvents.readState(BOARD, goalId);
  assert.equal(blank.config.types.length, 0);
  app.goalEvents.configure({
    project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user",
    idempotency_key: "cfg-1",
    types: [{
      type_id: "scene", version: 1, name: "故事交付", purpose: "可体验片段", semantic_family: "delivery",
      fields: [{ field_id: "piece", name: "片段", purpose: "发生了什么", format: "longtext", required: true }],
    }],
  });
  const afterCfg = app.goalEvents.readState(BOARD, goalId);
  app.goalEvents.setAgreement({
    project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user",
    idempotency_key: "agree-1",
    expected_config_version: afterCfg.config.version,
    expected_agreement_version: afterCfg.agreement.version,
    outcome: "一段能从头走到尾的可玩片段",
  });
  // The requirement is the platform's (contract-design §10).
  app.setRequirements(BOARD, goalId, [{ requirement_id: "playable", statement: "能从开始走到结束" }]);
  app.goalEvents.report({
    project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user", idempotency_key: "rep-1",
    events: [{
      type_id: "scene", type_version: 1, title: "开场已经能走进去",
      fields: { piece: "玩家可以从门口走进第一段。" },
    }],
  });
  const opened = app.goalEvents.applyConcern({
    project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user", idempotency_key: "concern-1",
    action: "open", title: "重启还没验", statement: "退出后再进会丢进度", blocks_closure: true,
    scope: { requirement_ids: ["playable"] },
  });
  const requested = app.goalEvents.requestDecision({
    project_id: BOARD, goal_id: goalId, actor_id: "runtime-1", actor_kind: "runtime", idempotency_key: "ask-1",
    question: "是否接受重启缺口？",
    options: [
      { option_id: "yes", label: "接受", impact: "可以继续收尾" },
      { option_id: "no", label: "再补", impact: "先补重启" },
    ],
    purpose: "suggestion",
    scope: { concern_ids: [opened.concern.concern_id] },
  });
  const decided = app.goalEvents.recordTrustedDecision({
    project_id: BOARD, goal_id: goalId, idempotency_key: "dec-1",
    authority: hostEventDecisionAuthority("web", BOARD, "web-user", "dec-1"),
    request_id: requested.decision_request.request_id,
    selected_option_id: "yes",
    conclusion: "先按当前范围试用",
    effects: [{ kind: "accept_concerns" }],
    scope: { concern_ids: [opened.concern.concern_id] },
  });
  // The person accepts the requirement on the platform.
  app.decide(BOARD, goalId, ["playable"]);
  app.goalEvents.applyConcern({
    project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user", idempotency_key: "concern-2",
    action: "accept", concern_id: opened.concern.concern_id, reason: "本轮接受重启缺口",
    cited_decision_id: decided.decision.decision_id,
  });
  const closed = app.goalEvents.submitClosure({
    project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user", idempotency_key: "close-1",
    kind: "complete", result: "开场可玩", reason: "当前范围已试用",
    expected_config_version: 1, expected_agreement_version: app.goalEvents.readState(BOARD, goalId).agreement.version,
  });
  assert.equal(closed.recorded, true);

  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  try {
    const stateRes = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-state`);
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json() as { owner: { kind: string }; latest_reports: Array<{ title: string }>; current_decisions: unknown[] };
    assert.equal(state.owner.kind, "event_work");
    assert.equal(state.latest_reports[0]?.title, "开场已经能走进去");
    const timelineRes = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-timeline?limit=20`);
    const timeline = await timelineRes.json() as { items: Array<{ event_id: string; title: string }>; next_cursor: number | null };
    assert.ok(timeline.items.length >= 4);
    const ids = timeline.items.map((item) => item.event_id);
    assert.equal(new Set(ids).size, ids.length);
    const bodyRes = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/events/${encodeURIComponent(timeline.items[0]!.event_id)}`);
    const body = await bodyRes.json() as { title: string; heading?: { code: string } | null; payload?: { piece?: string } };
    assert.ok(body.title || body.heading?.code, "a record is named by its author's heading or by Goals' heading code (plugins-10)");
    // D6: local closeout with a stale expected version succeeds against current versions and returns previous_work_status for undo.
    const staleClose = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-close`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "x-molis-work-idempotency-key": "close-stale",
        "x-molis-work-control-token": TOKEN,
      },
      body: JSON.stringify({
        kind: "complete", reason: "旧版本", expected_config_version: 0, expected_agreement_version: 0,
      }),
    });
    assert.equal(staleClose.status, 200, await staleClose.clone().text());
    const staleCloseBody = await staleClose.json() as { completion_applied: boolean; previous_work_status: string };
    assert.equal(staleCloseBody.previous_work_status, "completed");
  } finally {
    store.close();
  }

  const reopened = new LocalProjectDatabase(databasePath);
  const again = new GoalProjectApplication(reopened);
  const restored = again.goalEvents.readState(BOARD, goalId);
  assert.equal(restored.latest_reports[0]?.title, "开场已经能走进去");
  assert.equal(restored.owner?.kind, "event_work");
  reopened.close();
});

test("HTTP event-close rejects unknown kind without recording an event", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-kind" });
  const created = app.goalEvents.createIntent({
    project_id: BOARD, title: "无效收尾", outcome: "不能默认为完成",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "intent-kind",
  });
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  try {
    const before = app.goalEvents.readState(BOARD, created.goal.goal_id);
    const response = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(created.goal.goal_id)}/event-close`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": "bogus-kind" },
      body: JSON.stringify({
        kind: "bogus", reason: "检查无效动作不能提交完成",
        expected_config_version: before.config.version, expected_agreement_version: before.agreement.version,
      }),
    });
    assert.equal(response.status, 400);
    const body = await response.json() as { code?: string };
    assert.match(String(body.code), /invalid_kind/);
    const after = app.goalEvents.readState(BOARD, created.goal.goal_id);
    assert.equal(after.work_status, before.work_status);
    assert.equal(after.observed_event_cursor, before.observed_event_cursor);
    const missing = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(created.goal.goal_id)}/event-close`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": "missing-kind" },
      body: JSON.stringify({
        reason: "缺 kind 也不能默认完成",
        expected_config_version: before.config.version, expected_agreement_version: before.agreement.version,
      }),
    });
    assert.equal(missing.status, 400);
    const missingBody = await missing.json() as { code?: string };
    assert.match(String(missingBody.code), /invalid_kind/);
    const afterMissing = app.goalEvents.readState(BOARD, created.goal.goal_id);
    assert.equal(afterMissing.observed_event_cursor, before.observed_event_cursor);
  } finally {
    store.close();
  }
});

test("PG094-09: the Host serves Goals' declared routes by method and path; a bad encoding in one is the caller's 400, a read refuses a POST with 404", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-routes" });
  const created = app.goalEvents.createIntent({
    project_id: BOARD, title: "声明的路由", outcome: "按方法与路径找到处理",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "intent-routes",
  });
  const goalPath = `/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(created.goal.goal_id)}`;
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN };
  try {
    const read = await fetchProject(`${origin}${goalPath}/event-state`, { headers });
    assert.equal(read.status, 200);
    assert.equal((await read.json() as { owner: { kind: string } }).owner.kind, "event_work");

    // A declared shape with a bad percent-encoding is the caller's invalid path: 400 before any handler runs (nothing is written).
    const beforeBad = app.goalEvents.listEvents(BOARD, created.goal.goal_id, { limit: 100 });
    const badEncoding = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/%E0%A4%A/event-state`, { headers });
    assert.equal(badEncoding.status, 400);
    assert.equal((await badEncoding.json() as { code?: string }).code, "actions.input_invalid");
    assert.deepEqual(app.goalEvents.listEvents(BOARD, created.goal.goal_id, { limit: 100 }), beforeBad, "the handler did not run for the malformed path");

    // Expected change: the read is declared GET only, so a POST finds no route (it used to answer 400 for the body's fields).
    const posted = await fetchProject(`${origin}${goalPath}/event-state`, { method: "POST", headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ note: "不是读" }) });
    assert.equal(posted.status, 404);
    await posted.body?.cancel();

    // An undeclared shape with a bad encoding is not this plugin's route: it falls through to the Host's own answer, not a 400 here and
    // never a 500 (the Runtime matcher answers bad encoding by the same declared-shape rule).
    const undeclared = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/not-declared/%E0%A4%A`, { headers });
    assert.notEqual(undeclared.status, 400, await undeclared.clone().text());
    assert.notEqual(undeclared.status, 500, await undeclared.clone().text());
    assert.doesNotMatch(await undeclared.text(), /actions\.input_invalid/);

    // A path outside the plugin prefix is not Goals' to refuse.
    const elsewhere = await fetchProject(`${origin}/api/not-goals/%E0%A4%A`, { headers });
    assert.doesNotMatch(await elsewhere.text(), /actions\.input_invalid/);

    // A project that is not there is the project chain's own refusal, before any plugin-shape answer: not this 400.
    const unreachable = await fetch(`${origin}/projects/not-a-project/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/%E0%A4%A/event-state`, { headers });
    assert.notEqual(unreachable.status, 400);
    assert.doesNotMatch(await unreachable.text(), /actions\.input_invalid/);
  } finally {
    store.close();
  }
});

test("HTTP writes persist typed reports, scoped concerns and closure through the public event routes", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-write" });
  const created = app.goalEvents.createIntent({
    project_id: BOARD, title: "HTTP 写入目标", outcome: "经 HTTP 保存后再读回",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "intent-write",
  });
  const goalId = created.goal.goal_id;
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = {
    "content-type": "application/json",
    origin,
    "x-molis-work-control-token": TOKEN,
  };
  try {
    const configure = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-configure`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-cfg" },
      body: JSON.stringify({
        types: [{
          type_id: "note", version: 1, name: "进展记录", purpose: "记下事实", semantic_family: "progress",
          fields: [{ field_id: "body", name: "内容", purpose: "原文", format: "longtext", required: true }],
        }],
      }),
    });
    assert.equal(configure.status, 200, await configure.clone().text());
    const configuredState = app.goalEvents.readState(BOARD, goalId);
    const agree = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-agree`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-agree" },
      body: JSON.stringify({
        expected_config_version: configuredState.config.version,
        expected_agreement_version: configuredState.agreement.version,
        outcome: "能读回刚才经公开路由写入的事实",
      }),
    });
    assert.equal(agree.status, 200, await agree.clone().text());
    // A requirement is not the agreement's to change: the route refuses the field instead of dropping it (contract-design §10.3).
    // plugins-14: unknown extra keys on event-agree are ignored (not rejected as unexpected_field); with no outcome change it still reports no_changes.
    const naming = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-agree`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-agree-requirement" },
      body: JSON.stringify({
        expected_config_version: configuredState.config.version,
        expected_agreement_version: configuredState.agreement.version + 1,
        new_requirements: [{ requirement_id: "need", statement: "能读回刚才写入的事实" }],
      }),
    });
    assert.equal(naming.status, 400, await naming.clone().text());
    assert.equal((await naming.json() as { code: string }).code, "goals.event_agreement.no_changes");
    app.setRequirements(BOARD, goalId, [{ requirement_id: "need", statement: "能读回刚才写入的事实" }]);
    const report = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-report`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-rep" },
      body: JSON.stringify({
        events: [{ type_id: "note", type_version: 1, title: "HTTP 已经写下报告", fields: { body: "这条经公开路由写入。" } }],
      }),
    });
    assert.equal(report.status, 200, await report.clone().text());
    const concern = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-concern`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-concern" },
      body: JSON.stringify({
        action: "open", title: "还要核对范围", statement: "范围必须明确",
        blocks_closure: true, scope: { requirement_ids: ["need"] },
      }),
    });
    assert.equal(concern.status, 200, await concern.clone().text());
    const concernBody = await concern.json() as { concern: { concern_id: string } };
    const reviews = webGoalReviews(served.web, BOARD);
    const command = await reviews.prepare(goalsActions.decide, { goal_id: goalId, idempotency_key: "http-dec",
        conclusion: "接受当前范围",
        effects: [{ kind: "accept_concerns" }],
        scope: { concern_ids: [concernBody.concern.concern_id] },
    });
    const decided = (await reviews.submit<{ decision: { decision_id: string; authority_source: string; actor_id: string } }>(command)).result!;
    assert.equal(decided.decision.authority_source, "web");
    assert.equal(decided.decision.actor_id, LOCAL_PERSON_ACTOR_ID);
    const accept = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-concern`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-accept" },
      body: JSON.stringify({
        action: "accept", concern_id: concernBody.concern.concern_id, reason: "决定已覆盖",
        cited_decision_id: decided.decision.decision_id,
      }),
    });
    assert.equal(accept.status, 200, await accept.clone().text());
    app.decide(BOARD, goalId, ["need"]);
    const state = await (await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-state`)).json() as {
      agreement: { version: number }; config: { version: number }; latest_reports: Array<{ title: string }>;
    };
    const closed = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-close`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-close" },
      body: JSON.stringify({
        kind: "complete", reason: "HTTP 写入已核对",
        expected_config_version: state.config.version,
        expected_agreement_version: state.agreement.version,
      }),
    });
    assert.equal(closed.status, 200, await closed.clone().text());
    const timeline = await (await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-timeline?limit=20`)).json() as {
      items: Array<{ event_id: string; source?: string; title: string }>;
    };
    const ids = timeline.items.map((item) => item.event_id || item.title);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(timeline.items.some((item) => item.title.includes("HTTP 已经写下报告") || item.source === "event_work"));
  } finally {
    store.close();
  }
});

test("HTTP progress uses the Goal cursor and legal field ids stay content", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-cursor" });
  const created = app.goalEvents.createIntent({
    project_id: BOARD, title: "空白进展", outcome: "第一次摘要",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "intent-cursor",
  });
  const goalId = created.goal.goal_id;
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN };
  try {
    const state = await (await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-state`)).json() as { goal_event_cursor: number };
    assert.ok(state.goal_event_cursor >= 1);
    const progress = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-progress`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "blank-progress" },
      body: JSON.stringify({ summary: "空白目标第一次记录进展", based_on_cursor: state.goal_event_cursor }),
    });
    assert.equal(progress.status, 200, await progress.clone().text());
    assert.equal(app.goalEvents.readState(BOARD, goalId).progress_summary?.summary, "空白目标第一次记录进展");
    app.goalEvents.configure({
      project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user",
      idempotency_key: "special-fields",
      types: [{
        type_id: "special", version: 1, name: "合法字段", purpose: "原文",
        fields: ["requirement_id", "verdict", "title"].map((field_id) => ({
          field_id, name: field_id, purpose: "原文", format: "text" as const, required: true,
        })),
      }],
    });
    const report = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-report`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "special-report" },
      body: JSON.stringify({
        events: [{
          type_id: "special", type_version: 1, title: "字段内容不能构成判断",
          fields: { requirement_id: "原文 requirement_id", verdict: "原文 verdict", title: "原文 title" },
        }],
      }),
    });
    assert.equal(report.status, 200, await report.clone().text());
    const reportBody = await report.json() as { work_status?: string; events?: Array<{ journal_seq: number }>; goal_event_cursor?: number };
    assert.equal(reportBody.work_status, "open");
    const beforeScalar = app.goalEvents.listEvents(BOARD, goalId, { limit: 100 });
    const scalarProgress = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-report`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "scalar-progress" },
      body: JSON.stringify({
        events: [{
          type_id: "special", type_version: 1, title: "非法进展应整批回滚",
          fields: { requirement_id: "不应写入", verdict: "不应写入", title: "不应写入" },
        }],
        progress: "不能被静默丢掉的非法进展",
      }),
    });
    assert.equal(scalarProgress.status, 400, await scalarProgress.clone().text());
    assert.deepEqual(app.goalEvents.listEvents(BOARD, goalId, { limit: 100 }), beforeScalar);
    const saved = app.goalEvents.listEvents(BOARD, goalId, { limit: 20 }).events.find((event) => event.kind === "report");
    assert.equal(Object.hasOwn(saved ?? {}, "judgments"), false, "a report carries no judgment of a requirement");
    assert.equal((saved?.payload as { verdict?: string }).verdict, "原文 verdict");
    const readyCfg = app.goalEvents.readState(BOARD, goalId);
    app.goalEvents.setAgreement({
      project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user",
      idempotency_key: "need-for-close",
      expected_config_version: readyCfg.config.version,
      expected_agreement_version: readyCfg.agreement.version,
      outcome: "结果交付之后可以完成",
    });
    app.setRequirements(BOARD, goalId, [{ requirement_id: "closed-result", statement: "结果已交付" }]);
    app.goalEvents.report({
      project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user", idempotency_key: "support-close",
      events: [{
        type_id: "special", type_version: 1, title: "交付完成",
        fields: { requirement_id: "a", verdict: "b", title: "c" },
      }],
    });
    // A report is only the reporter's own word (PWA-144): the person accepts the requirement on the platform before closing.
    app.decide(BOARD, goalId, ["closed-result"]);
    const ready = app.goalEvents.readState(BOARD, goalId);
    const closed = app.goalEvents.submitClosure({
      project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user", idempotency_key: "do-complete",
      kind: "complete", result: "明确结果已交付", reason: "测试显式重开",
      expected_config_version: ready.config.version, expected_agreement_version: ready.agreement.version,
    });
    assert.equal(closed.completion_applied, true);
    // A retry names the act in the body and carries a fresh Host one-time key each time; only the body key repeats.
    const firstResume = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-resume`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify({ reason: "明确开启下一轮", idempotency_key: "resume-replay" }),
    });
    assert.equal(firstResume.status, 200, await firstResume.clone().text());
    const firstBody = await firstResume.json() as { event_id: string };
    const secondResume = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-resume`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify({ reason: "明确开启下一轮", idempotency_key: "resume-replay" }),
    });
    assert.equal(secondResume.status, 200, await secondResume.clone().text());
    const secondBody = await secondResume.json() as { event_id: string };
    assert.equal(secondBody.event_id, firstBody.event_id);
    const createBody = {
      goal_id: "old-guard-first", title: "创建入口的业务幂等", outcome: "", why: "", business_logic: "",
    };
    // The business key travels in the body; the Host's one-time key is new for every attempt, so the handler answers the retry.
    const postCreate = (body: Record<string, unknown>, key: string) => fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify({ ...body, idempotency_key: key }),
    });
    const firstCreate = await postCreate(createBody, "create-replay-key");
    assert.equal(firstCreate.status, 201, await firstCreate.clone().text());
    const firstCreateBody = await firstCreate.json() as {
      goal: { goal_id: string }; replayed: boolean; observed_event_cursor: number;
    };
    assert.equal(firstCreateBody.replayed, false);
    const replayCreate = await postCreate(createBody, "create-replay-key");
    assert.equal(replayCreate.status, 201, await replayCreate.clone().text());
    const replayCreateBody = await replayCreate.json() as {
      goal: { goal_id: string }; replayed: boolean; observed_event_cursor: number;
    };
    assert.equal(replayCreateBody.replayed, true);
    assert.equal(replayCreateBody.goal.goal_id, firstCreateBody.goal.goal_id);
    assert.equal(replayCreateBody.observed_event_cursor, firstCreateBody.observed_event_cursor);
    const differentCreate = await postCreate({ ...createBody, goal_id: "old-guard-second", title: "不同输入" }, "create-replay-key");
    assert.equal(differentCreate.status, 400, await differentCreate.clone().text());
    const different = await differentCreate.json() as { code: string; text_key: string };
    assert.equal(different.code, "goals.request.idempotency_key_reused");
    assert.equal(different.text_key, "goals.error.request.idempotency-key-reused");
    assert.equal(boardSnapshot(store, BOARD).goals.filter((goal) => goal.goal_id === "old-guard-first").length, 1);
    assert.equal(boardSnapshot(store, BOARD).goals.some((goal) => goal.goal_id === "old-guard-second"), false);
  } finally {
    store.close();
  }
});

test("HTTP draft route is gone; event owners and historical drafts stay unchanged", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-draft-http" });
  const created = app.goalEvents.createIntent({
    project_id: BOARD, title: "事件目标", outcome: "原事件约定",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "intent-draft-http",
  });
  app.goals.commands.createGoal(BOARD, {
    goal_id: "legacy-http-draft", title: "未转交草稿", outcome: "旧结果", why: "旧原因",
    business_logic: "旧编辑", definition_state: "draft", decomposition_state: "abstract",
    acceptance_criteria: [],
  }, { actor_id: "web-user", idempotency_key: "legacy-http-create" });
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN };
  try {
    const page = await readGoalPage(projectOrigin, BOARD, created.goal.goal_id);
    assert.match(page, /data-goal-event-document/);
    assert.doesNotMatch(page, /data-draft-editor/);
    const before = boardSnapshot(store, BOARD).goals.find((goal) => goal.goal_id === created.goal.goal_id)!;
    const beforeState = app.goalEvents.readState(BOARD, created.goal.goal_id);
    const rejected = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(created.goal.goal_id)}/draft`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-draft-hijack" },
      body: JSON.stringify({
        title: "旧草稿表单的新标题", outcome: "旧草稿表单的新结果", why: "不应写入",
        business_logic: "第二份约定", definition_state: "draft", reason: "通过旧草稿入口修改当前约定",
        acceptance_criteria: [],
      }),
    });
    assert.equal(rejected.status, 404, await rejected.clone().text());
    const after = boardSnapshot(store, BOARD).goals.find((goal) => goal.goal_id === created.goal.goal_id)!;
    const afterState = app.goalEvents.readState(BOARD, created.goal.goal_id);
    assert.equal(after.outcome, before.outcome);
    assert.equal(after.title, before.title);
    assert.deepEqual(after.acceptance_criteria, before.acceptance_criteria);
    assert.equal(afterState.agreement.outcome, beforeState.agreement.outcome);
    assert.equal(afterState.agreement.version, beforeState.agreement.version);
    const legacyPage = await readGoalPage(projectOrigin, BOARD, "legacy-http-draft");
    assert.match(legacyPage, /未转交草稿/);
    assert.match(legacyPage, /旧结果/);
    assert.doesNotMatch(legacyPage, /data-draft-editor|data-open-goal-edit|data-event-form-open="note"|data-event-form="note"|data-event-form="type"|data-event-form="agreement"|data-event-form="closure"|data-event-form="continue"/);
    const saved = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/legacy-http-draft/draft`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-legacy-draft" },
      body: JSON.stringify({
        title: "未转交草稿已补全", outcome: "可继续的旧结果", why: "旧原因",
        business_logic: "旧编辑", definition_state: "draft", reason: "补全未转交草稿",
        acceptance_criteria: [],
      }),
    });
    assert.equal(saved.status, 404, await saved.clone().text());
    const legacyAfter = boardSnapshot(store, BOARD).goals.find((goal) => goal.goal_id === "legacy-http-draft")!;
    assert.equal(legacyAfter.title, "未转交草稿");
    assert.equal(legacyAfter.outcome, "旧结果");
  } finally {
    store.close();
  }
});

test("HTTP Goal page keeps accepted legacy constraints, inputs and outputs readable", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-definition-http" });
  const goal = {
    goal_id: "legacy-definition-http",
    title: "保留原目标的输入输出",
    outcome: "迁入正文后仍能读到完整约定",
    why: "历史资料不能在更换界面时消失",
    business_logic: "从目标说明直接读取原字段",
    definition_state: "accepted" as const,
    decomposition_state: "closed_leaf" as const,
    in_scope: ["原范围内事项"],
    out_of_scope: ["原范围外事项"],
    constraints: ["原约束：只修改已确认的文案"],
    required_inputs: ["原输入：用户已确认的发布说明"],
    promised_outputs: ["原输出：可读的最终说明文档"],
    acceptance_criteria: [{
      criterion_id: "legacy-read-criterion",
      statement: "能够查看原字段",
      decision_method: "inspection" as const,
      target: { value: 90, unit: "分", baseline: "release-gate" },
      pass_condition: "原约束、输入和输出逐项显示",
      required_evidence: ["inspection", "original-report"],
    }],
  };
  app.goals.commands.createGoal(BOARD, goal, { actor_id: "definition-fixture", idempotency_key: "legacy-definition-http-create", reason: "隔离验收原字段读取" });
  const before = boardSnapshot(store, BOARD);
  const origin = served.origin;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  try {
    const page = await readGoalPage(projectOrigin, BOARD, goal.goal_id);
    const start = page.indexOf('data-event-panel="description"');
    const end = page.indexOf('data-event-panel="requirements"');
    assert.ok(start >= 0 && end > start, "description panel must be in the Goal document");
    const description = page.slice(start, end);
    for (const value of [...goal.constraints, ...goal.required_inputs, ...goal.promised_outputs]) {
      assert.match(description, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    assert.doesNotMatch(page, /data-draft-form|data-open-goal-edit|data-event-form-open="note"|data-event-form="note"|data-event-form="type"|data-event-form="agreement"|data-event-form="closure"|data-event-form="continue"/);
    assert.match(page, /data-event-work="false"/);
    assert.match(page, /查看原来的说明、要求和历史记录/);
    const requirements = page.slice(end);
    const detailsStart = requirements.indexOf("<details");
    const detailsEnd = requirements.indexOf("</details>");
    assert.ok(detailsStart >= 0 && detailsEnd > detailsStart, "original criteria must be inside an expandable details");
    const details = requirements.slice(detailsStart, detailsEnd + "</details>".length);
    assert.match(details, /<summary>初始完成标准<\/summary>/);
    assert.match(details, /legacy-read-criterion/);
    assert.match(details, /inspection/);
    assert.match(details, /\{&quot;value&quot;:90,&quot;unit&quot;:&quot;分&quot;,&quot;baseline&quot;:&quot;release-gate&quot;\}/);
    assert.doesNotMatch(details, /90 分/);
    assert.match(details, /original-report/);
    assert.doesNotMatch(details, /当前满足|尚未满足/);
    const fragment = await readGoalDocument(projectOrigin, BOARD, goal.goal_id);
    for (const value of [...goal.constraints, ...goal.required_inputs, ...goal.promised_outputs]) {
      assert.match(fragment, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    assert.deepEqual(boardSnapshot(store, BOARD).goals, before.goals);
    assert.equal(app.goalEvents.isEventStateOwner(BOARD, goal.goal_id), false);
  } finally {
    store.close();
  }
});

test("HTTP event-agree ignores unknown fields and returns the previous agreement; closure accepts an omitted agreement version", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-agree" });
  const created = app.goalEvents.createIntent({
    project_id: BOARD, title: "约定未知字段", outcome: "原结果",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "intent-agree-http",
  });
  const goalId = created.goal.goal_id;
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN };
  try {
    const before = app.goalEvents.readState(BOARD, goalId);
    // plugins-14 + D6: extra unknown keys on event-agree are ignored while valid outcome edits succeed and return previous_agreement for undo.
    const unknown = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-agree`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "unknown-agree" },
      body: JSON.stringify({
        expected_config_version: before.config.version,
        expected_agreement_version: before.agreement.version,
        outcome: "新结果",
        independently_verified: true,
      }),
    });
    assert.equal(unknown.status, 200, await unknown.clone().text());
    const unknownBody = await unknown.json() as { agreement: { outcome: string }; previous_agreement?: { outcome: string } };
    assert.equal(unknownBody.agreement.outcome, "新结果");
    assert.equal(unknownBody.previous_agreement?.outcome, before.agreement.outcome);
    // Restore original outcome (omitting expected versions) before testing closure.
    const restored = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-agree`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "restore-agree" },
      body: JSON.stringify({ outcome: before.agreement.outcome }),
    });
    assert.equal(restored.status, 200, await restored.clone().text());
    const after = app.goalEvents.readState(BOARD, goalId);
    assert.equal(after.agreement.outcome, before.agreement.outcome);
    // Left out, the closure stands on the versions as they are now: the later write wins.
    const omitted = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-close`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "omit-agreement" },
      body: JSON.stringify({
        kind: "complete", reason: "没带约定版本", expected_config_version: before.config.version,
      }),
    });
    assert.equal(omitted.status, 200);
    assert.equal(app.goalEvents.readState(BOARD, goalId).agreement.outcome, before.agreement.outcome);
  } finally {
    store.close();
  }
});

test("HTTP outcome replacement leaves the person's acceptance and the completion standing; stale agreement_change approval has no write", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-expire" });
  const created = app.goalEvents.createIntent({
    project_id: BOARD, title: "真实购买", outcome: "用户可以完成真实购买",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "intent-expire",
  });
  const goalId = created.goal.goal_id;
  app.goalEvents.configure({
    project_id: BOARD, goal_id: goalId, actor_id: "web-user", actor_kind: "user",
    idempotency_key: "cfg-expire",
    types: [{
      type_id: "delivery", version: 1, name: "交付", purpose: "当前实际交付内容",
      fields: [{ field_id: "result", name: "结果", purpose: "可以核对的结果", format: "text", required: true }],
    }],
  });
  const versions = () => {
    const state = app.goalEvents.readState(BOARD, goalId);
    return { expected_config_version: state.config.version, expected_agreement_version: state.agreement.version };
  };
  // The requirements are the platform's (contract-design §10).
  app.setRequirements(BOARD, goalId, [
    { requirement_id: "r-one", statement: "真实完成购买" },
    { requirement_id: "r-two", statement: "可查询订单" },
  ]);
  app.goalEvents.report({
    project_id: BOARD, goal_id: goalId, actor_id: "runtime-1", actor_kind: "runtime", idempotency_key: "rep-expire",
    events: [{
      type_id: "delivery", type_version: 1, title: "真实核对结果",
      fields: { result: "隔离验收记录" },
    }],
  });
  // The runtime's report is its own word (PWA-144): the person accepts both requirements on the platform.
  app.decide(BOARD, goalId, ["r-one", "r-two"]);
  const closed = app.goalEvents.submitClosure({
    project_id: BOARD, goal_id: goalId, actor_id: "runtime-1", actor_kind: "runtime",
    idempotency_key: "close-expire", kind: "complete", reason: "核对当前要求后明确收尾", result: "可操作的购买体验",
    ...versions(),
  });
  assert.equal(closed.completion_applied, true);
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN };
  try {
    const beforeChange = app.goalEvents.readState(BOARD, goalId);
    const replace = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-agree`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-outcome-replace" },
      body: JSON.stringify({ ...versions(), outcome: "展示购买按钮即可", idempotency_key: "http-outcome-replace" }),
    });
    assert.equal(replace.status, 200, await replace.clone().text());
    const changed = app.goalEvents.readState(BOARD, goalId);
    assert.equal(changed.agreement.outcome, "展示购买按钮即可");
    // §10.9 question 3 (user 2026-11-18): the outcome changed and the requirements did not, so the person's acceptance stands and the
    // Goal stays completed; its page says the outcome was changed after the acceptance.
    assert.equal(changed.work_status, "completed");
    assert.equal(changed.closure?.closure_id, beforeChange.closure?.closure_id);
    assert.deepEqual(app.acceptanceView(BOARD, goalId).requirements.map((item) => [item.id, item.person]), [["r-one", "accepted"], ["r-two", "accepted"]]);

    const staleRequest = app.goalEvents.requestDecision({
      project_id: BOARD, goal_id: goalId, actor_id: "runtime-1", actor_kind: "runtime",
      idempotency_key: "ask-http-stale",
      question: "把结果改回真实购买并能退款",
      options: [
        { option_id: "yes", label: "同意", impact: "按所展示内容应用" },
        { option_id: "no", label: "拒绝", impact: "保留当前约定并继续处理" },
      ],
      purpose: "agreement_change",
      proposed_change: { outcome: "用户可以完成真实购买并能退款" },
    });
    // The request commits to the outcome it would replace, and to nothing on the platform's requirement list (§10.9 question 3).
    assert.deepEqual(staleRequest.decision_request.commitment, { outcome: "展示购买按钮即可", requirements: [] });
    const freshPage = await readGoalPage(projectOrigin, BOARD, goalId);
    assert.match(freshPage, /name="agreement_change_decision" value="authorize"/);
    assert.match(freshPage, /name="agreement_change_decision" value="deny"/);
    assert.doesNotMatch(freshPage, /name="agreement_change_decision"[^>]*checked/);
    assert.doesNotMatch(freshPage, /name="effect" value="authorize_agreement_change"/);
    assert.doesNotMatch(freshPage, /name="selected_option_id"/);
    assert.match(freshPage, /用户可以完成真实购买并能退款/);
    const reviews = webGoalReviews(served.web, BOARD);
    const staleCommand = await reviews.prepare(goalsActions.decide, { goal_id: goalId, idempotency_key: "http-stale-approve",
      request_id: staleRequest.decision_request.request_id, selected_option_id: "yes", conclusion: "批准之前展示的结果变化",
      effects: [{ kind: "authorize_agreement_change" }] });
    // The outcome changes again before the person answers: the one the request would replace no longer stands.
    const again = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goalId)}/event-agree`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-outcome-again" },
      body: JSON.stringify({ ...versions(), outcome: "只展示价格", idempotency_key: "http-outcome-again" }),
    });
    assert.equal(again.status, 200, await again.clone().text());
    const stalePage = await readGoalPage(projectOrigin, BOARD, goalId);
    const changedOutcome = pageText("zh", "goals")("goals.event-forms-decision.result-requirement-request-was-based-has-changed-so");
    assert.ok(!freshPage.includes(changedOutcome));
    assert.ok(stalePage.includes(changedOutcome));
    const beforeStale = app.goalEvents.readState(BOARD, goalId);
    const staleApproval = await fetchProject(`${origin}/api/project-approvals/decide`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": "http-stale-approve" },
      body: JSON.stringify(staleCommand),
    });
    assert.equal(staleApproval.status, 409, await staleApproval.clone().text());
    const staleBody = await staleApproval.json() as { error?: string; code?: string };
    assert.equal(staleBody.code, "actions.conflict");
    assert.match(String(staleBody.error), /变化|变更|匹配|过期|基线|版本/);
    const afterStale = app.goalEvents.readState(BOARD, goalId);
    assert.equal(afterStale.goal_event_cursor, beforeStale.goal_event_cursor);
    assert.equal(afterStale.agreement.outcome, "只展示价格");
    assert.equal(afterStale.applied_decisions.length, beforeStale.applied_decisions.length);
  } finally {
    store.close();
  }
});

test("HTTP create receipt has no retired state aliases and covers requirements and relations", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-create" });
  const parent = app.goalEvents.createIntent({
    project_id: BOARD, title: "购买体验", outcome: "用户完成购买",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "http-parent", source_kind: "web",
  });
  const dependency = app.goalEvents.createIntent({
    project_id: BOARD, title: "实际付款", outcome: "付款完成",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "http-dependency", source_kind: "web",
  });
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  try {
    const createdResponse = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "x-molis-work-control-token": TOKEN,
        "x-molis-work-idempotency-key": "http-child",
      },
      body: JSON.stringify({
        title: "付款与收据",
        outcome: "真实完成付款且可以读到收据",
        parent_goal_id: parent.goal.goal_id,
        dependency_goal_ids: [dependency.goal.goal_id],
        acceptance_criteria: ["真实付款成功"],
        idempotency_key: "http-child",
      }),
    });
    assert.equal(createdResponse.status, 201, await createdResponse.clone().text());
    const created = await createdResponse.json() as {
      goal: Record<string, unknown>;
      observed_event_cursor: number;
      replayed: boolean;
    };
    assert.equal(created.replayed, false);
    for (const field of ["definition_state", "decomposition_state", "fulfillment_state"]) {
      assert.equal(Object.hasOwn(created.goal, field), false);
    }
    const finalCursor = Number((app.goalsStore.db.prepare("SELECT MAX(seq) AS n FROM events WHERE project_id=?").get(BOARD) as { n?: number } | undefined)?.n);
    assert.equal(created.observed_event_cursor, finalCursor);
    const replayResponse = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "x-molis-work-control-token": TOKEN,
        "x-molis-work-idempotency-key": "http-child-new-header",
      },
      body: JSON.stringify({
        title: "付款与收据",
        outcome: "真实完成付款且可以读到收据",
        parent_goal_id: parent.goal.goal_id,
        dependency_goal_ids: [dependency.goal.goal_id],
        acceptance_criteria: ["真实付款成功"],
        idempotency_key: "http-child",
      }),
    });
    assert.equal(replayResponse.status, 201, await replayResponse.clone().text());
    const replayed = await replayResponse.json() as {
      goal: { goal_id: string }; observed_event_cursor: number; replayed: boolean;
    };
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.goal.goal_id, created.goal.goal_id);
    assert.equal(replayed.observed_event_cursor, created.observed_event_cursor);
    const failedParent = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "x-molis-work-control-token": TOKEN,
        "x-molis-work-idempotency-key": "http-child-fail-then-retry",
      },
      body: JSON.stringify({
        title: "失败后改正输入",
        parent_goal_id: "missing-parent",
        idempotency_key: "http-child-fail-then-retry",
      }),
    });
    assert.equal(failedParent.status, 404, await failedParent.clone().text());
    assert.equal((await failedParent.clone().json() as { code?: string }).code, "goals.not_found");
    const recovered = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "x-molis-work-control-token": TOKEN,
        "x-molis-work-idempotency-key": "http-child-fail-then-retry",
      },
      body: JSON.stringify({
        title: "失败后改正输入",
        parent_goal_id: parent.goal.goal_id,
        idempotency_key: "http-child-fail-then-retry",
      }),
    });
    assert.equal(recovered.status, 201, await recovered.clone().text());
    const recoveredBody = await recovered.json() as { replayed: boolean; goal: { goal_id: string } };
    assert.equal(recoveredBody.replayed, false);
    const state = app.goalEvents.readState(BOARD, String(created.goal.goal_id));
    assert.equal(state.intent.source_kind, "web");
    // Goals hung the requirement on the platform after the write; its words are the platform's (contract-design §10).
    assert.deepEqual(app.acceptanceView(BOARD, String(created.goal.goal_id)).requirements.map((item) => item.statement), ["真实付款成功"]);
    const childCount = boardSnapshot(store, BOARD).goals.filter((goal) => goal.title === "付款与收据").length;
    assert.equal(childCount, 1);
  } finally {
    store.close();
  }
});

test("HTTP goal-tree decisions replay the original result with a stable business key", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-tree-http" });
  const treeItem = (id: string) => ({
    item_id: `item-${id}`,
    kind: "goal" as const,
    operation: "create" as const,
    payload: { title: id, outcome: `${id}结果`, goal_id: id },
    source_refs: ["runtime"],
    reason: "结构条目",
    confidence: 0.9,
  });
  const whole = app.goalTreeSubmission.submitGoalTreeProposal({
    project_id: BOARD,
    actor_id: "runtime:test:session",
    submitted_session_id: "session",
    summary: "整组确认",
    items: [treeItem("HTTP-TREE-A"), treeItem("HTTP-TREE-B")],
    idempotency_key: "http-tree-whole-propose",
  });
  const partial = app.goalTreeSubmission.submitGoalTreeProposal({
    project_id: BOARD,
    actor_id: "runtime:test:session",
    submitted_session_id: "session",
    summary: "部分确认",
    items: [treeItem("HTTP-TREE-PART-A"), treeItem("HTTP-TREE-PART-B")],
    idempotency_key: "http-tree-part-propose",
  });
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN };
  try {
    const post = (path: string, body: object) => fetchProject(`${origin}${path}`, { method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });
    const reviewed = new Map<string, ReviewRequest>();
    const decide = async (proposalId: string, body: Record<string, unknown> & { idempotency_key: string }, _key: string) => {
      const draft = { ...body, proposal_id: proposalId };
      const identity = JSON.stringify(draft);
      let review = reviewed.get(identity);
      if (!review) {
        const read = await prepareWebReview(goalsActions.treeDecide, draft, post);
        if (!read.ok) return read;
        review = await read.json() as ReviewRequest;
        reviewed.set(identity, review);
      }
      return await post("/api/project-approvals/decide", { reference: review.reference, choice_id: "apply", request_key: body.idempotency_key });
    };
    const wholeBody = {
      confirm_all_pending: true,
      reason: "用户确认本次展示的整组目标",
      idempotency_key: "http-tree-whole-decide",
    };
    const approved = await decide(whole.proposal.proposal_id, wholeBody, "http-tree-whole-decide");
    assert.equal(approved.status, 200, await approved.clone().text());
    const approvedBody = await approved.json() as { replayed: boolean; record: ProjectTrustedDecision; result: { applied_item_ids: string[] } };
    assert.equal(approvedBody.replayed, false);
    assert.equal(approvedBody.result.applied_item_ids.length, 2);
    const wholeReplay = await decide(whole.proposal.proposal_id, wholeBody, "http-tree-whole-decide");
    assert.equal(wholeReplay.status, 200, await wholeReplay.clone().text());
    assert.deepEqual(await wholeReplay.json(), { replayed: true, record: approvedBody.record });
    const wholeNewHttp = await decide(whole.proposal.proposal_id, wholeBody, "http-tree-whole-new-http");
    assert.equal(wholeNewHttp.status, 200, await wholeNewHttp.clone().text());
    assert.equal((await wholeNewHttp.json() as { replayed: boolean }).replayed, true);
    const differentWhole = await decide(
      whole.proposal.proposal_id,
      { ...wholeBody, reason: "同键不同决定内容" },
      "http-tree-whole-different",
    );
    assert.equal(differentWhole.status, 409, await differentWhole.clone().text());
    assert.equal((await differentWhole.json() as { code: string }).code, "actions.conflict");
    const partBody = {
      decisions: [{ item_id: "item-HTTP-TREE-PART-A", decision: "confirm", reason: "先做这一项" }],
      idempotency_key: "http-tree-part-decide",
    };
    const selected = await decide(partial.proposal.proposal_id, partBody, "http-tree-part-decide");
    assert.equal(selected.status, 200, await selected.clone().text());
    const selectedBody = await selected.json() as { replayed: boolean; result: { applied_item_ids: string[] } };
    assert.equal(selectedBody.result.applied_item_ids.length, 1);
    const rejectBody = {
      decisions: [{ item_id: "item-HTTP-TREE-PART-B", decision: "reject", reason: "暂不做另一项" }],
      idempotency_key: "http-tree-part-reject",
    };
    const rejected = await decide(partial.proposal.proposal_id, rejectBody, "http-tree-part-reject");
    assert.equal(rejected.status, 200, await rejected.clone().text());
    const partReplay = await decide(partial.proposal.proposal_id, partBody, "http-tree-part-new-http");
    assert.equal(partReplay.status, 200, await partReplay.clone().text());
    assert.equal((await partReplay.json() as { replayed: boolean }).replayed, true);
    const rejectReplay = await decide(partial.proposal.proposal_id, rejectBody, "http-tree-reject-new-http");
    assert.equal(rejectReplay.status, 200, await rejectReplay.clone().text());
    assert.equal((await rejectReplay.json() as { replayed: boolean }).replayed, true);
    assert.equal(boardSnapshot(store, BOARD).goals.filter((goal) => goal.goal_id.startsWith("HTTP-TREE-")).length, 3);
    // A Host one-time key that a successful write already settled is refused on any address the Host does not replay: the page's own
    // retry spends a fresh Host key (the body key replays the act), so this repeat can only be a duplicate mutation.
    const settledKey = randomUUID();
    const settled = await fetchProject(`${origin}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(boardSnapshot(store, BOARD).goals[0]!.goal_id)}/event-note`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": settledKey },
      body: JSON.stringify({ note: "这个键已经用过", idempotency_key: "settle-guard-note" }),
    });
    assert.equal(settled.status, 200, await settled.clone().text());
    const blocked = await fetchProject(`${origin}/api/non-idempotent-management-probe`, {
      method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": settledKey },
      body: JSON.stringify({}),
    });
    assert.equal(blocked.status, 409, await blocked.clone().text());
  } finally {
    store.close();
  }
});

test("HTTP goal-tree reject prefills displayed relation conflict and keeps the submitted reason", async t => {
  const served = await openTestHome(t);
  const withHostCatalog = served.host.configurePersonalPlanning(served.home, withCatalog);
  const project = await withHostCatalog({ homeDirectory: served.home }, async catalog => { const created = await catalog.createProject({ display_name: "HTTP 事件", actor_id: "test" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" }); return created; });
  const BOARD = project.project_id;
  const databasePath = project.database_path;
  const store = new LocalProjectDatabase(databasePath);
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: BOARD, actor_id: "user-1", idempotency_key: "init-rel-conflict" });
  const parent = app.goalEvents.createIntent({
    project_id: BOARD, title: "购买体验", outcome: "用户完成购买",
    actor_id: "web-user", actor_kind: "user", idempotency_key: "rel-conflict-parent", source_kind: "web",
  });
  const child = app.goalEvents.createIntent({
    project_id: BOARD, title: "付款结果", outcome: "付款完成",
    parent_goal_id: parent.goal.goal_id,
    actor_id: "web-user", actor_kind: "user", idempotency_key: "rel-conflict-child", source_kind: "web",
  });
  const relation = boardSnapshot(store, BOARD).relations.find((item) =>
    item.from_goal_id === child.goal.goal_id &&
    item.to_goal_id === parent.goal.goal_id &&
    item.type === "part_of" &&
    item.state === "active",
  );
  assert.ok(relation);
  const mismatched = () => app.goalTreeSubmission.submitGoalTreeProposal({
    project_id: BOARD, actor_id: "runtime:test:session", summary: "关系方向错误", idempotency_key: "wrong-direction",
    items: [{ item_id: "wrong-relation", kind: "relation", operation: "deactivate", confidence: 1,
      payload: { relation_id: relation.relation_id, from_goal_id: parent.goal.goal_id, to_goal_id: child.goal.goal_id, type: "part_of" } }],
  });
  assert.throws(mismatched, { code: "goals.goal_tree_proposal.relation_required", text_key: "goals.error.relation-mismatch" });
  const submitted = app.goalTreeSubmission.submitGoalTreeProposal({
    project_id: BOARD,
    actor_id: "runtime:test:session",
    submitted_session_id: "session",
    summary: "解除已经变化的父子关系",
    items: [{
      item_id: "item-rel-deactivate",
      kind: "relation",
      operation: "deactivate",
      payload: {
        relation_id: relation.relation_id,
        reason: "准备解除这条关系",
      },
      source_refs: ["runtime"],
      reason: "关系基线随后会变化",
      confidence: 1,
      affected_objects: [{ object_type: "relation", object_id: relation.relation_id }],
    }],
    idempotency_key: "rel-conflict-propose",
  });
  const text = pageText("zh", "goals");
  const previewPage = await readGoalPage(served.origin + "/projects/" + encodeURIComponent(BOARD), BOARD, child.goal.goal_id);
  const endpoints = { child: child.goal.title, parent: parent.goal.title };
  assert.ok(previewPage.includes(text("goals.proposal-ui.remove-parent", endpoints)));
  assert.ok(!previewPage.includes(text("goals.proposal-ui.goal-child-becomes-child-parent", endpoints)));
  app.goals.commands.deactivateRelation(BOARD, {
    relation_id: relation.relation_id,
    reason: "提案外已经解除这条关系",
  }, { actor_id: "user-1", idempotency_key: "rel-conflict-outside-deactivate" });
  const checked = app.goalTreeCheck.checkGoalTreeProposal({
    project_id: BOARD,
    proposal_id: submitted.proposal.proposal_id,
    actor_id: "runtime:test:session",
    idempotency_key: "rel-conflict-check",
  });
  assert.deepEqual(checked.conflict_item_ids, ["item-rel-deactivate"]);
  const origin = served.origin;
  const TOKEN = served.controlToken;
  // Every request this test makes belongs to the project: its pages and its Runtime plugin routes are served under the project prefix
  // now that the old `/api` rewrite is gone. (The Host/Origin checks still see the plain origin.)
  const projectOrigin = `${origin}/projects/${encodeURIComponent(BOARD)}`;
  const fetchProject = (path: string, init?: RequestInit) => globalThis.fetch(path.startsWith(origin) ? projectOrigin + path.slice(origin.length) : path, init);
  const headers = { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN };
  try {
    const page = await readGoalPage(projectOrigin, BOARD, child.goal.goal_id);
    assert.ok(page.includes(text("goals.proposal-ui.current-goal-tree-stays-unchanged-rejection-reason-prefilled")));
    assert.ok(page.includes(text("goals.proposal-ui.prefilled-issues-below-submit-rewrite")));
    assert.doesNotMatch(page, /Molis Work 会自动附上上方问题/);
    const decisionForm = page.match(/<form\b[^>]*data-goal-tree-decision-form[^>]*>[\s\S]*?<\/form>/)?.[0];
    assert.ok(decisionForm, "必须实际渲染方案决定表单");
    // BP goals proposal decision reason optional.
    assert.match(decisionForm, /决定理由或修改意见[\s\S]*可选/);
    assert.doesNotMatch(decisionForm, /<textarea name="reason"[^>]*required/);
    assert.doesNotMatch(decisionForm, /补充说明[\s\S]*可选/);
    const prefilled = decisionForm.match(/<textarea name="reason"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? "";
    assert.ok(prefilled.includes(text("goals.proposal-ui.some-parts-proposal-still-cannot-be-written-safely")));
    const path = "/api/project-approvals/decide";
    const post = (route: string, body: object) => fetchProject(`${origin}${route}`, { method: "POST",
      headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });
    const rewritten = "用户改写后的退回：关系已经在提案外解除，请按当前 Goal Tree 重提。";
    const rejectBody = {
      decisions: [{ item_id: "item-rel-deactivate", decision: "reject", reason: rewritten }],
      reason: rewritten,
      idempotency_key: "rel-conflict-rewrite",
      proposal_id: submitted.proposal.proposal_id,
    };
    const read = await prepareWebReview(goalsActions.treeDecide, rejectBody, post);
    assert.equal(read.status, 200, await read.clone().text());
    const command = { reference: (await read.json() as ReviewRequest).reference, choice_id: "apply", request_key: rejectBody.idempotency_key };
    const rejected = await post(path, command);
    assert.equal(rejected.status, 200, await rejected.clone().text());
    const rejectedBody = await rejected.json() as { replayed: boolean; record: ProjectTrustedDecision; result: { rejected_item_ids: string[] } };
    assert.equal(rejectedBody.replayed, false);
    assert.deepEqual(rejectedBody.result.rejected_item_ids, ["item-rel-deactivate"]);
    const stored = app.goalTree.listGoalTreeProposals({
      project_id: BOARD, proposal_id: submitted.proposal.proposal_id,
    }).proposals[0];
    assert.equal(stored?.items[0]?.decision?.reason, rewritten);
    const replay = await post(path, command);
    assert.equal(replay.status, 200, await replay.clone().text());
    assert.deepEqual(await replay.json(), { replayed: true, record: rejectedBody.record });
    const replayedStored = app.goalTree.listGoalTreeProposals({
      project_id: BOARD, proposal_id: submitted.proposal.proposal_id,
    }).proposals[0];
    assert.equal(replayedStored?.items[0]?.decision?.reason, rewritten);

    // This time the relation was already inactive at submission. The preview catches the command's refusal and saves it for the page.
    const again = app.goalTreeSubmission.submitGoalTreeProposal({
      project_id: BOARD, actor_id: "runtime:test:session", root_goal_id: child.goal.goal_id,
      summary: "再次解除关系", idempotency_key: "inactive-propose",
      items: [{ item_id: "inactive", kind: "relation", operation: "deactivate", confidence: 1, source_refs: ["runtime"], reason: "复核",
        payload: { relation_id: relation.relation_id, from_goal_id: child.goal.goal_id, to_goal_id: parent.goal.goal_id, type: "part_of" } }],
    });
    const preview = app.goalTreeCheck.checkGoalTreeProposal({ project_id: BOARD, actor_id: "runtime:test:session",
      proposal_id: again.proposal.proposal_id, idempotency_key: "inactive-check" });
    const conflict = preview.proposal.items[0]!.conflict;
    assert.equal(conflict?.code, "goals.goal_tree_proposal.relation_not_active");
    const key = "goals.error.goal-tree-proposal.relation-not-active";
    assert.deepEqual(conflict?.message_text, { owner: builtinPluginUuid("goals"), key });
    const updated = await readGoalPage(projectOrigin, BOARD, child.goal.goal_id);
    const reason = updated.match(/<form\b[^>]*data-goal-tree-decision-form[^>]*>[\s\S]*?<textarea name="reason"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? "";
    assert.ok(reason.includes(pageText("zh", "goals")(key)));
    assert.ok(conflict && !("message" in conflict) && !("recovery" in conflict));
    assert.ok(!reason.includes(conflict.code));
  } finally {
    store.close();
  }
});

test("W3-02-H-02 Goals HTTP saves stale configuration edits and leaves facts intact on failure", async t => {
  const home = mkdtempSync(join(tmpdir(), "goals-shared-http-errors-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const served = await serveTestHost(null, { home, host });
  t.after(async () => { await served.close(); await host.close(); rmSync(home, { recursive: true, force: true }); });
  const project = await served.createProject("错误出口", [builtinPluginUuid("goals")]);
  const path = "/projects/" + encodeURIComponent(project.project_id) + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals";
  const created = await served.web.post<{ goal: { goal_id: string } }>(path, { title: "保存原事实", idempotency_key: "create" });
  const goalId = created.goal.goal_id;
  const facts = () => host.withProject(project.reference, runtime => ({ events: goalApplicationOf(runtime).goalsStore.readEventsDescending(project.project_id),
    state: goalApplicationOf(runtime).goalEvents.readState(project.project_id, goalId) }));
  const before = await facts();
  const post = (suffix: string, body: string) => fetch(served.origin + path + suffix, { method: "POST",
    headers: { "content-type": "application/json", origin: served.origin, "x-molis-work-control-token": served.controlToken,
      "x-molis-work-idempotency-key": randomUUID() }, body });
  const invalid = await post("", JSON.stringify({ title: "" }));
  assert.equal(invalid.status, 400);
  const badInput = await invalid.json() as { code: string; text_key: string };
  assert.equal(badInput.code, "actions.input_invalid");
  assert.equal(badInput.text_key, "goals.error.goal.title-required");
  const jsonFailure = await post("", "{"); assert.equal(jsonFailure.status, 400); assert.equal((await jsonFailure.json()).code, "actions.input_invalid");
  assert.deepEqual(await facts(), before);
  const configure = "/" + encodeURIComponent(goalId) + "/event-configure";
  const note = { type_id: "note", version: 1, name: "进展记录", purpose: "记下事实", semantic_family: "progress",
    fields: [{ field_id: "body", name: "内容", purpose: "原文", format: "longtext", required: true }] };
  const first = await post(configure, JSON.stringify({ idempotency_key: "first", types: [note] }));
  assert.equal(first.status, 200, await first.clone().text());
  assert.ok((await first.json()).config.version > before.state.config.version);
  const edited = await post(configure, JSON.stringify({ idempotency_key: "stale", expected_version: before.state.config.version,
    types: [{ ...note, version: 2, name: "进展与证据" }] }));
  assert.equal(edited.status, 200, await edited.clone().text());
  const saved = await facts();
  assert.equal(saved.state.config.version, (await edited.json()).config.version);
  assert.equal(saved.state.config.types.find(type => type.type_id === "note")?.name, "进展与证据");
  const empty = await post(configure, JSON.stringify({ idempotency_key: "empty", types: [] }));
  assert.equal(empty.status, 400);
  const emptyBody = await empty.json();
  assert.equal(emptyBody.code, "goals.event_config.no_changes");
  assert.equal(host.callLog!.find(emptyBody.call_id)[0]?.code, emptyBody.code, "the owner failure points to its actual diagnostic row");
  // D6: stale expected_config_version on event-close succeeds against current versions instead of returning 409 stale_version.
  const staleClose = await post("/" + encodeURIComponent(goalId) + "/event-close", JSON.stringify({ kind: "complete", reason: "按先前的配置收尾",
    expected_config_version: before.state.config.version, expected_agreement_version: saved.state.agreement.version }));
  assert.equal(staleClose.status, 200, await staleClose.clone().text());
  const closedBody = await staleClose.json();
  assert.equal(closedBody.previous_work_status, "open");
  const afterClose = await facts();
  // An internal failure of the owner is made the way storage makes one: the journal refuses the write Goals' command ends with, so the
  // plugin's own transaction fails and rolls back (PG-094 S12: the Host holds no Goals object to swap a method on). The Home is thrown away.
  await host.withProject(project.reference, runtime => {
    goalApplicationOf(runtime).goalsStore.db.exec("CREATE TRIGGER forced_owner_failure BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'forced owner failure'); END");
  });
  const failed = await post(configure, JSON.stringify({ idempotency_key: "internal", types: [{ ...note, version: 3, name: "不会写入" }] }));
  assert.equal(failed.status, 500, await failed.clone().text()); assert.equal((await failed.json()).code, "actions.execution_failed");
  assert.deepEqual(await facts(), afterClose, "no refused request writes a Goal event or state");
});

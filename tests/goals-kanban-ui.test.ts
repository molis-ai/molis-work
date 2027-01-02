import { expandedStylesheet, releasePage } from "./fixtures/release-pages.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { goalsRenderers, testGoalUi as test, withGoalLocale } from "./goals-page-mount.js";
import { GOAL_DISPLAY_STATUSES, type GoalsMomentumItem, type GoalsMomentumBoardView } from "@molis-ai/molis-work-plugin-goals";
import type { GoalRelationRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";

import { tightenServedCss } from "@molis-ai/molis-work-app-local-host";
import { currentLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { workbench } from "@molis-ai/molis-work-plugin-goals/registration";

const GOAL_CANVAS_STYLES = workbench.stylesheet;
assert.ok(GOAL_CANVAS_STYLES, "the Goals workbench declares a stylesheet");

test("the installed Goals page ships the complete stylesheet including the canvas rules", async () => {
  const served = releasePage(builtinPluginUuid("goals")).style;
  assert.ok(served);
  assert.equal(expandedStylesheet(served), expandedStylesheet(await tightenServedCss(GOAL_CANVAS_STYLES)));
});

const escapeHtml = (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const renderer = goalsRenderers.momentum({ translate: t.text, escapeHtml, icon, currentLocale,
  renderVisibleGoalStatus: item => `<span>${item.display_status}</span>` });
const item = (id: string, title = id, display_status: GoalsMomentumItem["display_status"] = "continue"): GoalsMomentumItem => ({
  goal: { goal_id: id, title, priority: 1, created_at: "2026-08-01", updated_at: "2026-09-05", fulfillment_state: display_status === "completed" ? "satisfied" : "unmet", acceptance_criteria: [], outcome: `${id} outcome` },
  status: display_status === "completed" ? "satisfied" : "execution_pending", work_state: "execution_pending", display_status, relations: [], reasons: [], events: [] });
const relation = (id: string, type: GoalRelationRecord["type"], from: string, to: string): GoalRelationRecord => ({
  relation_id: id, project_id: "board", type, from_goal_id: from, to_goal_id: to, state: "active", reason: "part",
  created_by: "user", created_at: "2026-09-05", deactivated_at: null });
const view = (goals: GoalsMomentumItem[], relations: GoalRelationRecord[] = []): GoalsMomentumBoardView => ({
  goals, archived_goals: [item("ARCHIVED")], trashed_goals: [item("TRASHED")], snapshot: { relations } });
const columnIds = (html: string) => [...html.matchAll(/data-kanban-column="([^"]+)"/g)].map((match) => match[1]);
const columnBody = (html: string, status: string) => {
  const match = html.match(new RegExp(`data-kanban-column="${status}"[\\s\\S]*?</section>`));
  return match?.[0] ?? "";
};

test("kanban keeps all visible-status columns, empty columns, and current-tree cards only", () => {
  const parent = item("ROOT", "Parent", "waiting");
  const child = item("APP", 'User "<title>', "in_progress");
  const ready = item("NEXT", "Next");
  const membership = relation("app-root", "part_of", "APP", "ROOT");
  const model = view([ready, child, parent], [membership]);
  const html = renderer.renderGoalKanban(model, "APP", model.goals);
  assert.deepEqual(columnIds(html), [...GOAL_DISPLAY_STATUSES]);
  assert.match(html, /data-goal-kanban/);
  assert.match(html, /data-kanban-group/);
  assert.match(html, /goal-kanban-chevron/);
  assert.match(html, /goal-kanban-caret/);
  assert.match(html, /goal-kanban-status/);
  // RING-05: grouped status uses the same ring as the Goal's own status; 「进行中」 spins (the person's decision, 2026-12-18).
  assert.match(columnBody(html, "in_progress"), /<span class="goal-kanban-status"[^>]*>[\s\S]*data-mw-state="running"/);
  assert.match(columnBody(html, "completed"), /data-mw-state="done"/);
  assert.doesNotMatch(html, /#icon-chevron-right/);
  assert.match(columnBody(html, "continue"), /data-goal-id="NEXT"/);
  assert.match(columnBody(html, "in_progress"), /data-goal-id="APP"/);
  assert.match(columnBody(html, "waiting"), /data-goal-id="ROOT"/);
  assert.match(columnBody(html, "waiting_user"), /<details data-kanban-group>/);
  assert.match(columnBody(html, "waiting_user"), /class="goal-kanban-count">0</);
  assert.match(columnBody(html, "waiting_user"), /class="goal-kanban-empty">这一栏还没有目标</);
  assert.match(columnBody(html, "in_progress"), /class="goal-kanban-count">1</);
  assert.match(columnBody(html, "in_progress"), /<details open data-kanban-group>/);
  assert.doesNotMatch(columnBody(html, "in_progress"), /goal-kanban-empty/);
  assert.doesNotMatch(columnBody(html, "waiting_user"), /data-kanban-card(?!s)/);
  assert.match(columnBody(html, "in_progress"), /<strong>User &quot;&lt;title&gt;<\/strong>[\s\S]*goal-kanban-card-meta[\s\S]*属于：Parent/);
  assert.match(html, /属于：Parent/);
  assert.match(html, /User &quot;&lt;title&gt;/);
  assert.match(html, /APP outcome/);
  assert.match(html, /data-kanban-card[^>]*data-goal-id="APP"[^>]*class="[^"]*is-selected/);
  assert.doesNotMatch(html, /data-goal-id="ARCHIVED"|data-goal-id="TRASHED"/);
  assert.doesNotMatch(html, /data-graph-frame|draggable="true"|>还没有目标<|从想要的结果开始|创建第一条 Goal|data-open-create|<h1>/);
});

test("kanban localizes column labels without translating user titles or adding how-to copy", () => {
  const user = item("USER", "看板");
  const html = withGoalLocale("en", () => renderer.renderGoalKanban(view([user]), "USER", [user]));
  assert.match(html, /<strong>看板<\/strong>/);
  assert.match(html, />Ready to advance</);
  assert.match(html, />In progress</);
  assert.match(html, />Needs your decision</);
  assert.match(html, />Waiting</);
  assert.ok(html.includes(`>${withGoalLocale("en", () => t.text("goals.state-execution-blocked.label"))}<`));
  assert.match(html, />Completed</);
  assert.match(html, />Canceled</);
  assert.doesNotMatch(html, /Kanban|How to use|Click a card to open/);
});

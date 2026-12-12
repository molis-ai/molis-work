import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { createWorkbenchUiHost } from "@molis-ai/molis-work-app-workbench";
import { goalsRenderers, testGoalUi as test, withGoalLocale } from "./goals-page-mount.js";
import { GOALS_RELATION_UI_CONTRIBUTION_ID, type GoalsRelationItem } from "@molis-ai/molis-work-plugin-goals";
import type { GoalRelationRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";

const escapeHtml = (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const renderer = goalsRenderers.relation({ translate: t.text, escapeHtml, icon });
const item = (id: string, title = id): GoalsRelationItem => ({ goal: { goal_id: id, title, archived_at: null, priority: 1, created_at: "2026-09-05" },
  status: "execution_pending", display_status: "continue", relations: [], events: [] });
const relation = (id: string, type: GoalRelationRecord["type"], from: string, to: string): GoalRelationRecord => ({
  relation_id: id, project_id: "board", type, from_goal_id: from, to_goal_id: to, state: "active", reason: 'Keep "direction" <safe>',
  created_by: "user", created_at: "2026-09-05", deactivated_at: null });

test("relation contribution preserves all nine types, direction, target ordering, and separate Decision history", () => {
  assert.ok(createWorkbenchUiHost().list().some(entry => entry.contribution_id === GOALS_RELATION_UI_CONTRIBUTION_ID));
  const current = item("current", 'Current "<goal>');
  const target = item("target", "Target");
  const later = { ...item("later"), display_status: "completed" as const };
  current.relations = [relation("up", "depends_on", "current", "target"), relation("down", "part_of", "target", "current")];
  const view = { goals: [current, later, target], archived_goals: [] };
  const html = renderer.renderRelations(current, view, true, '<aside data-decision-history="owner">Decision history</aside>');
  assert.match(html, /data-current-goal-name="Current &quot;&lt;goal&gt;"/);
  // Relation changes proposed by tools wait in the Inbox: the note links there as a plugin surface, not to a page of its own.
  assert.match(html, new RegExp(String.raw`<a href="\/" data-work-surface-link="${builtinPluginUuid("inbox")}">Inbox<\/a>`));
  assert.doesNotMatch(html, /href="\/decisions"/);
  assert.match(html, /value="target" data-goal-name="Target"/);
  assert.ok(html.indexOf('value="target" data-goal-name') < html.indexOf('value="later" data-goal-name'));
  assert.match(html, /name="direction" required/);
  assert.match(html, /value="outgoing" selected/);
  assert.match(html, /value="incoming"/);
  for (const type of ["part_of", "depends_on", "conflicts_with", "mitigates", "extends", "replaces", "corrects", "invalidates", "migrates_from"]) {
    assert.match(html, new RegExp('option value="' + type + '"'));
  }
  assert.match(html, /Keep &quot;direction&quot; &lt;safe&gt;/);
  assert.match(html, /<span class="relation-kind">依赖<\/span>/);
  assert.match(html, /<span class="relation-kind">包含<\/span>/);
  assert.ok(html.trimEnd().endsWith('<aside data-decision-history="owner">Decision history</aside>'));
});

test("inactive relation retains reason and direction without writable controls; archived/read-only forms disappear", () => {
  const current = item("current");
  const archived = item("archived", "Archived target");
  archived.goal.archived_at = "2026-09-05";
  current.relations = [{ ...relation("old", "extends", "archived", "current"), state: "inactive" }];
  current.events = [{ type: "relation.deactivated", object_id: "old", reason: "No longer needed" }];
  const view = { goals: [current], archived_goals: [archived] };
  const html = renderer.renderRelations(current, view);
  assert.match(html, /relation-inactive-history/);
  assert.match(html, /Archived target/);
  assert.match(html, /No longer needed/);
  assert.match(html, /data-select-goal="archived"/);
  assert.doesNotMatch(html, /data-relation-deactivate-open|data-relation-deactivate-form/);
  assert.match(html, /还没有其他目标可供关联/);
  current.relations = [relation("active", "depends_on", "current", "archived")];
  assert.doesNotMatch(renderer.renderRelations(current, view, false), /<form|data-relation-deactivate-open/);
  current.goal.archived_at = "2026-09-05";
  assert.doesNotMatch(renderer.renderRelations(current, view), /<form|data-relation-deactivate-open/);
  assert.equal(renderer.renderRelationForm(current, view), "");
});

test("a goal title that resembles the empty editor's CSS class still gets a relation editor", () => {
  const current = item("current"), target = item("target", "My relation-editor-empty spike");
  const html = renderer.renderRelations(current, { goals: [current, target], archived_goals: [] });
  assert.match(html, /<details[^>]+data-relation-editor\b/);
  assert.match(html, /<form[^>]+data-relation-form\b/);
});

test("FSS-36 relation form and rows preserve directions and show English controls beside original titles and reasons", () => {
  const current = item("current", "用户标题");
  const other = item("other", "另一个用户标题");
  current.relations = [relation("up", "depends_on", "current", "other"), relation("down", "part_of", "other", "current")];
  const view = { goals: [current, other], archived_goals: [] };
  const english = withGoalLocale("en", () => renderer.renderRelationForm(current, view));
  assert.match(english, /data-relation-form/);
  assert.match(english, /data-live-form="relation-current"/);
  // BP goals relation reason optional.
  assert.match(english, /name="reason" rows="3" placeholder=/);
  assert.match(english, /另一个用户标题/);
  assert.match(english, /data-out-label="depends on" data-in-label="depended on by" data-description="The left Goal waits for the right Goal to finish/);
  assert.match(english, /data-out-label="mitigates" data-in-label="mitigated by"/);
  assert.doesNotMatch(english, /正在修改目标关联关系/);
  const rows = withGoalLocale("en", () => renderer.renderRelations(current, view, false));
  assert.match(rows, /<span class="relation-kind">depends on<\/span>/);
  assert.match(rows, /<span class="relation-kind">contains<\/span>/);
  assert.match(rows, /Current Goal → depends on → 另一个用户标题/);
  assert.match(rows, /Keep &quot;direction&quot; &lt;safe&gt;/);
  assert.match(withGoalLocale("zh", () => renderer.renderRelationForm(current, view)), /正在修改目标关联关系/);
});

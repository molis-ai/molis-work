import assert from "node:assert/strict";
import { goalsRenderers, testGoalUi as test, withGoalLocale } from "./goals-page-mount.js";
import type { GoalsDialogItem } from "@molis-ai/molis-work-plugin-goals/page";
import { icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const renderer = goalsRenderers.dialogs({ translate: t.text, escapeHtml, icon });
const goal = (id: string, display_status: GoalsDialogItem["display_status"], priority: number): GoalsDialogItem => ({
  goal: { goal_id: id, title: 'Title "<safe> ' + id, created_at: "2026-09-05", priority }, status: "execution_pending", display_status,
});

test("create dialog preserves editable Draft fields, limits and parent/dependency ordering without altering input", () => {
  const items = [goal("finished", "completed", 100), goal("later", "continue", 10), goal('first"', "continue", 90)];
  const before = structuredClone(items), html = renderer.renderCreateDialog(items);
  assert.deepEqual(items, before);
  for (const name of ["goal_id", "priority", "title", "outcome", "why", "business_logic", "acceptance_criteria", "parent_goal_id", "dependency_goal_ids"]) assert.ok(html.includes('name="' + name + '"'));
  assert.match(html, /name="title" required autocomplete="off"/);
  // Decision 91: the title box takes the whole title; nothing cuts it.
  assert.doesNotMatch(html, /name="title"[^>]*maxlength/);
  assert.match(html, /name="priority" type="number" min="0" max="100" value="50"/);
  assert.match(html, /Title &quot;&lt;safe&gt;/);
  const optionIds = [...html.matchAll(/<option value="([^"]*)"/g)].map(match => match[1]);
  assert.deepEqual(optionIds, ["", "first&quot;", "later", "finished"]);
  const dependencyIds = [...html.matchAll(/name="dependency_goal_ids" value="([^"]*)"/g)].map(match => match[1]);
  assert.deepEqual(dependencyIds, ["first&quot;", "later", "finished"]);
  assert.match(html, /data-create-error role="alert" hidden/);
  assert.ok(html.includes(t("goals.dialogs-ui.create-goal")));
  assert.doesNotMatch(html, /name="user_confirmed"/);
});

test("empty create and recoverable trash dialogs retain independent creation; BP goals trash reason optional", () => {
  const empty = renderer.renderCreateDialog([]);
  assert.ok(empty.includes(t("goals.dialogs-ui.stand-alone-goal-no-parent")));
  assert.doesNotMatch(empty, /name="dependency_goal_ids"/);
  assert.match(empty, /data-parent-preview/);
  assert.match(empty, /data-dependency-preview/);
  const trash = renderer.renderGoalTrashDialog();
  assert.doesNotMatch(trash, /name="reason"[^>]*maxlength/);
  assert.doesNotMatch(trash, /name="reason"[^>]*required/);
  for (const lang of ["zh", "en", "ja"]) withGoalLocale(lang, () => {
    const note = renderer.renderGoalTrashDialog().match(/data-goal-trash-note>([^<]*)<\/p>/u)?.[1];
    assert.ok(note);
    assert.equal(note, t("goals.dialogs-ui.can-be-undone-goal-history-kept-currently-active"));
  });
  assert.match(trash, /data-goal-trash-error role="alert" hidden/);
  for (const hook of ["data-goal-trash-form", "data-goal-trash-title", "data-goal-trash-description", "data-goal-trash-target-title", "data-goal-trash-target-id", "data-goal-trash-note", "data-goal-trash-reason-label", "data-goal-trash-submit", "data-close-goal-trash"]) assert.ok(trash.includes(hook));
  const english = withGoalLocale("en", () => renderer.renderCreateDialog([]));
  assert.ok(english.includes(withGoalLocale("en", () => t("goals.dialogs-ui.create-goal"))));
  assert.ok(!english.includes(t("goals.dialogs-ui.stand-alone-goal-no-parent")));
});

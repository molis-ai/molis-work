import assert from "node:assert/strict";
import { goalsRenderers, testGoalUi as test, withGoalLocale } from "./goals-page-mount.js";
import { type GoalsPolicyItem } from "@molis-ai/molis-work-plugin-goals";
import { icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";

const base = { human_approval: true };
const escapeHtml = (value: unknown) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const renderer = goalsRenderers.policy({ icon, escapeHtml });
const item = {
  goal: { goal_id: 'goal-"<unsafe>' },
  policy_bindings: [{ policy_binding_id: "policy-project", goal_id: null, scope: "project_default", policy: base,
    state: "active", created_by: "user", reason: "Minimum baseline", created_at: "2026-09-05" }],
  resolved_policy: base,
} as GoalsPolicyItem;

test("W1-18-GOAL-POLICY-01 Goals shows current rules and Goal requirements without a Goal override form", () => {
  const html = renderer.renderPolicyEditor(item);
  assert.match(html, /data-goal-policy-requirements/);
  assert.match(html, /data-event-reader="requirements"/);
  assert.doesNotMatch(html, /data-policy-form|name="goal_id"|GOAL OVERRIDE|<input|<textarea/);
  assert.match(html, /<dt>你的确认<\/dt><dd><strong>需要<\/strong>/);
  assert.doesNotMatch(html, /data-live-form="policy-project_default-/);
});

test("progress checks describe the resolved policy without writing it", () => {
  for (const { policy, phrase } of [{ policy: base, phrase: "最后需要你确认结果。" }, { policy: { human_approval: false }, phrase: "不需要你的最终确认。" }]) {
    const before = structuredClone(policy), html = renderer.renderProgressCheckSummary(policy);
    assert.ok(html.includes(phrase));
    assert.doesNotMatch(html, /<form|<input|type="submit"/);
    assert.deepEqual(policy, before);
  }
  const english = withGoalLocale("en", () => renderer.renderProgressCheckSummary(base));
  assert.match(english, /You need to approve the final result/);
});

test("archived/read-only policy presentation has no writable forms and locale remains request-local", () => {
  const readOnly = withGoalLocale("en", () => renderer.renderPolicyEditor(item, { editGoal: false }));
  assert.match(readOnly, /Effective rules now/);
  assert.ok(readOnly.includes(withGoalLocale("en", () => t.text("goals.policy-ui.have-final-confirmation"))));
  assert.doesNotMatch(readOnly, /data-policy-form|<input|<textarea/);
  const chinese = withGoalLocale("zh", () => renderer.renderPolicyEditor(item));
  assert.ok(chinese.includes(t.text("goals.policy-ui.effective-rules-now")));
  assert.doesNotMatch(chinese, /Effective rules now/);
});

test("APR-19 Goals renders the resolved approval rule and the link to its platform owner", () => {
  const view = { ...item, resolved_policy: { human_approval: false } };
  const before = structuredClone(view);
  const html = renderer.renderPolicyEditor(view);
  assert.match(html, /href="__PROJECT_RULES_SETTINGS__"/);
  assert.doesNotMatch(html, /<form|name="reason"|name="goal_id"|name="human_approval"|Minimum baseline/);
  assert.deepEqual(view, before);
  const english = withGoalLocale("en", () => renderer.renderPolicyEditor(view));
  assert.match(english, /Effective rules now/);
  assert.match(english, /Your final approval isn’t required/i);
});

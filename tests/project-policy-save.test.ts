import assert from "node:assert/strict";
import test from "node:test";
import { projectRulesPage } from "./fixtures/project-review-entry.js";
import { openTestHome } from "./fixtures/test-home.js";

test("APR-19 SUP-07 rule saves atomically preserve history, let a stale retry win locally and require the protected local entry", async t => {
  const host = await openTestHome(t);
  const project = await host.createProject("Project rule save");
  const rules = projectRulesPage(host, project.project_id);
  const before = await rules.read();
  const scope = { kind: "project_default" };
  const first = { kind: "set", scope, requires_person: true, reason: "Review the final result", expected_revision: before.revision };
  const saved = await rules.change(first);
  const original = saved.rules[0]!;
  assert.equal(original.requires_person, true);
  assert.equal(original.reason, first.reason);
  assert.equal(saved.rules.length, before.rules.length + 1);
  // SUP-07 / D6 (#2835): a form sent again from an old revision saves (last write wins); the rule it replaces stays in the history.
  const retried = await rules.change(first);
  const current = retried.rules[0]!;
  assert.equal(current.requires_person, true);
  assert.equal(retried.rules.find(rule => rule.id === original.id)?.state, "replaced");
  assert.deepEqual(await rules.read(), retried);
  const second = { ...first, requires_person: false, reason: "The current task can finish without an extra rule", expected_revision: retried.revision };
  await assert.rejects(rules.change({ ...second, requires_person: "false" }), { code: "actions.input_invalid" });
  const refused = await fetch(`${host.origin}/api/settings/authorizations/project-rules?project=${encodeURIComponent(project.project_id)}`, {
    method: "POST", headers: { origin: host.origin, "content-type": "application/json", "x-molis-work-idempotency-key": crypto.randomUUID() },
    body: JSON.stringify(second),
  });
  assert.equal(refused.status, 403);
  assert.deepEqual(await rules.read(), retried);
  // W1-b: a field the scope does not declare is dropped before the save, so the rule keeps the plain scope.
  const changed = await rules.change({ ...second, scope: { ...scope, reviewers: 2 } });
  assert.equal(changed.rules[0]?.state, "active");
  assert.doesNotMatch(JSON.stringify(changed.rules[0]), /reviewers/u);
  assert.equal(changed.rules[0]?.requires_person, false);
  assert.equal(changed.rules[0]?.reason, second.reason);
  assert.equal(changed.rules.find(rule => rule.id === current.id)?.state, "replaced");
  assert.equal(changed.rules.find(rule => rule.id === current.id)?.change_reason, second.reason);
  assert.deepEqual(await rules.read(), changed);
  // User 2026-12-06: a rule saves without a reason; it keeps an empty reason and the rule it replaced an empty change reason.
  const { reason: _omitted, ...unexplained } = { ...second, requires_person: true, expected_revision: changed.revision };
  const plain = await rules.change(unexplained);
  assert.equal(plain.rules[0]?.requires_person, true);
  assert.equal(plain.rules[0]?.reason, "");
  assert.equal(plain.rules.find(rule => rule.id === changed.rules[0]?.id)?.state, "replaced");
  assert.equal(plain.rules.find(rule => rule.id === changed.rules[0]?.id)?.change_reason, "");
});

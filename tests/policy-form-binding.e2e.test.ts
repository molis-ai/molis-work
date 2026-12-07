import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";

test("W1-18-GOAL-POLICY-01 Goal requirements use events, while the project rules page saves its current default once", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const { origin, projectId, command, sessionId, evaluate, navigate, waitFor, click, goals } = browser;
  const prefix = `/projects/${projectId}`;
  assert.ok(projectId);
  const app = new GoalProjectApplication(browser.store);
  const goal = app.goalEvents.createIntent({ project_id: projectId, title: "规则入口", outcome: "只通过现行合同保存", actor_id: "web-user",
    actor_kind: "user", source_kind: "web", idempotency_key: "policy-current-goal" }).goal;
  // Every rules request the page sends is kept for this browser session, through any reload a save causes.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const original = window.fetch;
    window.fetch = (url, options) => { if (String(url).includes('/api/settings/authorizations/project-rules?') && options?.method === 'POST') {
      const posts = JSON.parse(sessionStorage.getItem('policy-posts') || '[]'); posts.push(JSON.parse(options.body).scope); sessionStorage.setItem('policy-posts', JSON.stringify(posts)); }
      return original(url, options); }; })()` }, sessionId);
  // The Goal details sit beside the work at a desktop width; below 840px they fold away.
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/" + goal.goal_id }, sessionId));
  await browser.openGoalWork();
  const posts = () => evaluate<Array<{ kind: string }>>("JSON.parse(sessionStorage.getItem('policy-posts') || '[]')");
  const projectDefaults = () => JSON.stringify(browser.store.db.prepare(`SELECT id, requires_person FROM project_approval_rules
    WHERE json_extract(scope_json, '$.kind') = 'project_default' AND state = 'active'`).all());
  const before = projectDefaults();

  await goals.waitFor("!!document.querySelector('[data-goal-event-document]')", 15_000);
  assert.equal(await goals.evaluate("!!document.querySelector('[data-policy-form] [name=goal_id], [data-policy-form] [name=scope][value=goal]')"), false);
  assert.equal(await evaluate("!!document.querySelector('[data-policy-form] [name=goal_id], [data-policy-form] [name=scope][value=goal]')"), false);
  await goals.click('[data-goal-event-document]:not([hidden]) [data-goal-requirement-progress]');
  assert.equal(await goals.evaluate("!!document.querySelector('[data-event-form=\"requirement\"]')"), false,
    "requirements live in the platform acceptance drawer rather than an inline Goal form");
  assert.equal(await goals.evaluate("!!document.querySelector('[data-event-panel=\"requirements\"] [data-acceptance-review]')"), true);
  await goals.click('[data-event-panel="requirements"] [data-event-form-open="agreement"]');
  await goals.evaluate(`(() => { const form = document.querySelector('[data-event-form="agreement"]');
    form.querySelector('[name="outcome"]').value = '由用户核对真实结果';
    form.querySelector('[name="outcome"]').dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await goals.click('[data-event-form="agreement"] button[type=submit]');
  await goals.waitFor("document.querySelector('[data-document-pane]')?.getAttribute('aria-busy') !== 'true' && document.querySelector('[data-goal-event-document]')?.textContent.includes('由用户核对真实结果')", 10_000);
  assert.equal(app.goalEvents.readState(projectId, goal.goal_id).agreement.outcome, "由用户核对真实结果");
  assert.deepEqual(await posts(), []);
  assert.equal(projectDefaults(), before, "a Goal agreement change does not rewrite the project default");

  await navigate(() => command("Page.navigate", { url: origin + "/settings/authorizations?view=project-rules&project=" + projectId }, sessionId));
  await waitFor("!!document.querySelector('[data-authorization-rule-form]') && !document.querySelector('[data-authorization-rules-section]')?.hidden", 15_000);
  assert.equal(await evaluate("document.querySelector('[data-authorization-project]').value"), projectId);
  const beforeChecked = await evaluate<boolean>("document.querySelector('[data-authorization-rule-form] [name=requires_person]').checked");
  const accepted = !beforeChecked;
  await command("Network.enable", {}, sessionId);
  await command("Network.setBlockedURLs", { urls: [origin + "/api/settings/authorizations/project-rules?*"] }, sessionId);
  await click("[data-authorization-rule-form] [name=requires_person]");
  await waitFor("!document.querySelector('[data-authorization-rule-error]').hidden", 10_000);
  assert.deepEqual(await posts(), [{ kind: "project_default" }]);
  assert.equal(projectDefaults(), before, "a disconnected submission changes no project rule");
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await evaluate("document.querySelector('[data-authorization-rule-form]').requestSubmit()");
  await waitFor("!document.querySelector('[data-authorization-rule-status]').hidden", 10_000);
  const saved = JSON.parse(projectDefaults()) as { requires_person: number }[];
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.requires_person, accepted ? 1 : 0);
});

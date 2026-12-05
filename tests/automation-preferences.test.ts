import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AutomationRecommender, hideAutomationSuggestions } from "@molis-ai/molis-work-service-automation-recommender";

test("BLIND-28 keeps preferences beyond the former 200 choices across reopening and editing", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-automation-preferences-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "config"));
  const owner = { actor: "person", project: "project", incarnation: "current" };
  const suggestions = Array.from({ length: 201 }, (_, index) => ({
    id: index.toString(16).padStart(64, "0"), title: "Suggestion " + index,
  }));
  hideAutomationSuggestions(home, owner, suggestions.slice(0, 200));
  hideAutomationSuggestions(home, owner, suggestions.slice(200));
  const ports = { directories: [], assertCurrent() {}, read: async () => assert.fail("No directory to scan"),
    candidates: async () => ({ rows: [], gaps: [], assertCurrent() {} }) };
  const control = { assertCurrent() {}, beforeEffect() {} };
  const service = new AutomationRecommender(home);
  const report = await service.scan(owner, ports, control);
  const expected = suggestions.map(item => ({ ...item, choice: "hidden" }));
  assert.deepEqual(report.preferences?.choices, expected);
  await service.change(owner, { save_token: report.save_token, suggestion_id: suggestions[0]!.id, choice: "show" }, control);
  const reopened = await new AutomationRecommender(home).scan(owner, ports, control);
  assert.deepEqual(reopened.preferences?.choices, expected.slice(1));
});

import assert from "node:assert/strict";
import test from "node:test";
import { pluginConsentActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { DUE_REMINDER_SCHEMA, PERSONAL_SPACE_PROJECT_ID, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { evaluationActions } from "@molis-ai/molis-work-contracts/services/evaluation";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { pluginInstallationsFor } from "../apps/local-host/dist/installed-stage-identity.js";

test("P1-21: the DueReminder schema rejects null project_id and accepts PERSONAL_SPACE_PROJECT_ID", () => {
  const validateReminder = compileActionSchema(DUE_REMINDER_SCHEMA as unknown as ActionSchema);
  const baseReminder = { reminder_id: "r1", due_at: "2026-12-01T10:00:00.000Z", title: "Review", subject: null, open: null };
  assert.equal(validateReminder({ ...baseReminder, project_id: PERSONAL_SPACE_PROJECT_ID }), true, JSON.stringify(validateReminder.errors));
  assert.equal(validateReminder({ ...baseReminder, project_id: "proj-1" }), true, JSON.stringify(validateReminder.errors));
  assert.equal(validateReminder({ ...baseReminder, project_id: null }), false);
  assert.equal(validateReminder({ ...baseReminder, project_id: "" }), false);
});

test("P1-22: observation prompts use hash and evaluation baseline_conditions.plugins uses UUID list", () => {
  const validateReport = compileActionSchema(observationActions.report.action.input_schema);
  const fact = (prompts: unknown) => ({ facts: [{ fact: "round.started", outcome: "succeeded", conditions: { prompts } }] });
  assert.equal(validateReport(fact([{ key: "assistant-base", hash: "abc123" }])), true, JSON.stringify(validateReport.errors));
  assert.equal(validateReport(fact([{ key: "assistant-base", version: 2 }])), false);

  const validateSample = compileActionSchema(evaluationActions.samplesPut.action.input_schema);
  const sample = (plugins: unknown) => ({
    sample_id: "s-1",
    version: 1,
    title: "Check",
    purpose: "own",
    work_mode: "assistant",
    initial_intent: "Summarize",
    query: {},
    expectations: [{
      expectation_id: "e1",
      stage: "delivery",
      description: "Produces summary",
      source: "human_reference",
      rule: { reference_id: "ref-1", guidance: "Summary is accurate" },
    }],
    baseline_conditions: { plugins },
  });
  assert.equal(validateSample(sample(["3fa81c26-b3c3-4aa7-acca-772ed57b1d6c"])), true, JSON.stringify(validateSample.errors));
  assert.equal(validateSample(sample({ "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c": "1.0.0" })), false);
});

test("P1-22 / P2-16: consent and bundled plugin action metadata drop retired always-on, Diff and official pack wording", () => {
  for (const action of Object.values(pluginConsentActions)) {
    assert.equal(action.action.description.includes("常开"), false, `${action.capability_id} mentions retired 常开`);
    assert.equal(action.action.description.includes("Diff"), false, `${action.capability_id} hardcodes Diff`);
  }
  assert.equal(pluginInstallActions.bundled.action.description.includes("官方技能包"), false);
  assert.equal(pluginInstallActions.bundled.action.description.includes("版本"), false);
});

test("3C #2: pluginInstallationsFor exposes only list and get with no projects() method", () => {
  const client = pluginInstallationsFor(
    { requireGrant: () => {} } as never,
    null,
    { list: () => [], get: () => null },
    () => {},
  );
  assert.ok(client);
  assert.deepEqual(Object.keys(client).sort(), ["get", "list"]);
  assert.equal("projects" in client, false);
});

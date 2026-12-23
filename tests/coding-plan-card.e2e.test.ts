import assert from "node:assert/strict";
import test from "node:test";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { openCoding } from "./fixtures/coding-browser.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { cogniaModelResponse, planningResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

test("Coding draws the plan the round submitted and keeps an identical JSON example in the conversation", { timeout: 180_000 }, async t => {
  const proposal = { title: "Review the parser", steps: [{ title: "Read the grammar", acceptance: "Identify the token boundaries" }], blockers: [] };
  const example = "Example only:\n```json\n" + JSON.stringify(proposal, null, 2) + "\n```\nEnd of example.";
  const submitPlan = planningResponse(proposal);
  let submit = false;
  const endpoint = await loopbackModel(t, (_url, request) => {
    const aside = asideReply(request.body);
    if (aside) return cogniaModelResponse(aside);
    return submit ? submitPlan() : cogniaModelResponse(example);
  });
  const page = await openCoding(t, "", home => seedConfiguredModels(home, [{ provider_id: "fixture", model_id: "planner" }], endpoint));
  if (!page) return;
  const id = await page.start(), project = `/projects/${page.projectId}`;
  const session = `${project}/api/plugins/${codingManifest.plugin_uuid}/sessions/${id}`;
  const { directories } = await page.web.get<{ directories: { default: boolean; workspace_id: string }[] }>(project + "/api/project-settings/directories");
  const workspace = directories.find(item => item.default)!;
  const plan = async (task: string) => (await page.web.post<{ run: { ref: AgentRunRef } }>(session + "/runs", {
    task, intent: "plan", workspace_id: workspace.workspace_id, provider_id: "fixture", model_id: "planner",
  })).run.ref.run_id;
  const completed = (runId: string) => until(async () => (await page.web.get<{ runs: AgentRunView[] }>(session + "?window=2")).runs.find(run => run.ref.run_id === runId && run.phase === "completed"));

  const original = "Propose a plan for reviewing the parser.", note = "Keep this note.\n  Check the punctuation 📖.";
  await completed(await plan(original));
  submit = true;
  const first = await plan(note);
  await completed(first);
  const saved = await page.web.post<{ plan: { source: { task: string; notes: string[] } } }>(session + "/plan", { run_id: first, expected_revision: 0 });
  assert.equal(saved.plan.source.task, original);
  assert.deepEqual(saved.plan.source.notes, [note]);
  submit = false;
  const second = await plan("Show the JSON as an example only.");
  const view = await completed(second), reply = view.turns.filter(turn => turn.kind === "assistant").at(-1)!;
  assert.equal(reply.text, example);
  await page.comeBack();

  const card = `[data-run="${first}"] .coding-plan-proposal`, ordinary = `[data-run="${second}"] [data-turn="${reply.turn_id}"]`;
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(ordinary)}))`);
  assert.deepEqual(await page.evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(card + " h3")}), node => node.textContent)`), [proposal.title]);
  assert.ok((await page.evaluate<string>(`document.querySelector(${JSON.stringify(card)}).textContent`)).includes(proposal.steps[0].acceptance));
  assert.equal(await page.evaluate(`document.querySelector('[data-run="${second}"] .coding-plan-proposal') === null`), true);
  const source = `[...document.querySelectorAll('details')].find(node => [...node.querySelectorAll(':scope > p')].some(p => p.textContent === ${JSON.stringify(original)}))`;
  await page.waitFor(`Boolean(${source})`);
  assert.deepEqual(await page.evaluate(`(() => { const panel = ${source}; panel.querySelector('summary').click();
    return [panel.open, ...Array.from(panel.querySelectorAll(':scope > p'), p => p.textContent)]; })()`), [true, original, note]);
  const text = await page.evaluate<string>(`document.querySelector(${JSON.stringify(ordinary)}).textContent`);
  for (const part of ["Example only:", proposal.steps[0].acceptance, "End of example."]) assert.ok(text.includes(part));
});

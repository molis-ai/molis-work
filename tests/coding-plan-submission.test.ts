import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { manifestProblems } from "./fixtures/declaration-manifest.js";
import { codingSdkRuntime } from "./fixtures/coding-sdk-runtime.js";

const proposal = { title: "Submitted plan", steps: [{ title: "Check", acceptance: "x < 10", story_points: 4 }], blockers: ["Need input", "  ", "Check price"] };
const prose = ["Quoted examples", "```json", JSON.stringify({ ...proposal, title: "Example in prose" }), "```", "```json", "{ unfinished", "```"].join("\n");

test("planner registration refuses a missing tool or an unsupported result field rule", () => {
  const issues = (change: (role: NonNullable<typeof codingManifest.agent>["roles"][number]) => void) => {
    const manifest = structuredClone(codingManifest);
    change(manifest.agent!.roles.find(role => role.role_id === "planner")!);
    return manifestProblems(manifest);
  };
  assert.equal(issues(() => {}), "");
  assert.ok(issues(role => { role.host_tools = role.host_tools!.filter(name => name !== "submit-result"); }));
  assert.ok(issues(role => { Object.assign(role.result_schema!.properties.title!, { unsupportedRule: true }); }).includes("unsupportedRule"));
});

test("Coding adopts only the latest valid planner submission and leaves malformed proposals uncommitted", async t => {
  const fixture = await codingSdkRuntime(t);
  const run = async (id: string, submissions: object[]) => {
    let turn = 0;
    fixture.answerModel(async () => {
      const input = submissions[turn++];
      return input ? cogniaScriptedResponse({ name: "submit-result", input }) : cogniaScriptedResponse(undefined, prose);
    });
    const path = `/sessions/${id}`;
    const started = await fixture.call(path + "/runs", { intent: "plan", task: "Plan the requested checks.", workspace_id: "work", provider_id: "fixture", model_id: "fixture" });
    assert.equal(started?.status, 200, JSON.stringify(started?.body));
    const { ref } = (started!.body as { run: { ref: AgentRunRef } }).run;
    const ended = Promise.withResolvers<AgentRunView>();
    const unsubscribe = fixture.adapter.observe(ref, view => {
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) ended.resolve(view);
    });
    const view = await ended.promise.finally(unsubscribe);
    return { view, path, save: (expected_revision = 0) => fixture.call(path + "/plan", { run_id: ref.run_id, expected_revision }) };
  };

  await fixture.create("valid");
  const valid = await run("valid", [{ ...proposal, title: "Earlier submission" }, proposal]);
  assert.deepEqual(valid.view.submitted_result, proposal);
  assert.ok(valid.view.turns.some(turn => turn.kind === "assistant" && turn.text === prose));
  await fixture.reopenSdk();
  assert.deepEqual((await fixture.adapter.read(valid.view.ref)).submitted_result, proposal);
  const saved = await valid.save();
  assert.equal(saved?.status, 200, JSON.stringify(saved?.body));
  const { content } = (saved!.body as { plan: { content: { title: string; blockers: string; steps: { story_points: number; estimate_source: string }[] } } }).plan;
  assert.equal(content.title, proposal.title);
  assert.equal(content.blockers, "Need input\nCheck price");
  assert.deepEqual([content.steps[0]!.story_points, content.steps[0]!.estimate_source], [4, "agent"]);

  for (const [id, submissions] of [
    ["only-prose", []],
    ["bad-schema", [proposal, { ...proposal, blockers: "none" }]],
    ["bad-dependency", [proposal, { ...proposal, steps: [{ title: "Loop", acceptance: "Run", after: [1] }] }]],
  ] as const) {
    await fixture.create(id);
    const rejected = await run(id, [...submissions]);
    if (id !== "bad-dependency") assert.equal(rejected.view.submitted_result, undefined, id);
    assert.equal((await rejected.save())?.status, 400, id);
    assert.equal(((await fixture.call(rejected.path + "/plan"))?.body as { plan: unknown }).plan, null, id);
  }
  const later = await run("valid", [{ ...proposal, steps: [] }]);
  assert.equal((await later.save(1))?.status, 400);
  const current = (await fixture.call(valid.path + "/plan"))?.body as { plan: unknown };
  assert.deepEqual(current.plan, (saved!.body as { plan: unknown }).plan, "the malformed later round preserves the adopted draft");
});

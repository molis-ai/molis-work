import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { manifestProblems } from "./fixtures/declaration-manifest.js";
import { codingSdkRuntime } from "./fixtures/coding-sdk-runtime.js";

const proposal = { title: "Submitted plan", summary: "Two checks are missing.", steps: [{ title: "Check", acceptance: "x < 10", questions: [{ question: "Which price?", options: [{ label: "Net" }, { label: "Gross" }] }] }] };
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
    const before = fixture.prompts.uses("system:agent-host/tool.submit-result").length;
    const offers: string[] = [], sent: string[] = [];
    const received = "system:agent-host/tool.submit-result.recorded";
    const earlier = fixture.prompts.uses(received).length;
    fixture.answerModel(async (_url, init) => {
      const request = JSON.parse(init.body);
      const last = request.messages.at(-1)?.content;
      if (Array.isArray(last)) for (const block of last) if (block.type === "tool_result") sent.push(JSON.stringify(block.content));
      const given = request.tools.find((tool: { name: string }) => tool.name === "submit-result");
      offers.push(given?.description);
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
    assert.equal(fixture.prompts.uses("system:agent-host/tool.submit-result").length, before + 1);
    const guide = fixture.prompts.inForce("system:agent-host", "tool.submit-result");
    assert.ok(offers.length && offers.every(description => description === guide.body));
    const feedback = fixture.prompts.inForce("system:agent-host", "tool.submit-result.recorded");
    const seen = sent.some(messages => messages.includes(`"${feedback.body}"`));
    assert.equal(seen, view.activity.some(call => call.name === "submit-result" && call.state === "completed"), id);
    assert.equal(fixture.prompts.uses(received).length, earlier + Number(seen));
    return { view, path, save: () => fixture.call(path + "/plan", { run_id: ref.run_id }) };
  };

  await fixture.create("valid");
  const valid = await run("valid", [{ ...proposal, title: "Earlier submission" }, proposal]);
  assert.deepEqual(valid.view.submitted_result, proposal);
  assert.ok(valid.view.turns.some(turn => turn.kind === "assistant" && turn.text === prose));
  await fixture.reopenSdk();
  assert.deepEqual((await fixture.adapter.read(valid.view.ref)).submitted_result, proposal);
  const saved = await valid.save();
  assert.equal(saved?.status, 200, JSON.stringify(saved?.body));
  assert.deepEqual(saved!.body, { revision: 1, content: { title: proposal.title, summary: proposal.summary, given: { step: 1, ask: 1 },
    steps: [{ id: "step-1", title: "Check", acceptance: "x < 10", questions: [{ id: "ask-1", text: "Which price?", options: [{ label: "Net" }, { label: "Gross" }] }] }] } });

  for (const [id, submissions, errorKey] of [
    ["only-prose", [], "coding.server.plan-answer-invalid"],
    ["bad-schema", [proposal, { ...proposal, summary: 5 }], "coding.server.plan-answer-invalid"],
    ["no-title", [{ ...proposal, steps: [{ title: " " }] }], "common.error.invalid"],
  ] as const) {
    await fixture.create(id);
    const rejected = await run(id, [...submissions]);
    if (id === "only-prose" || id === "bad-schema") assert.equal(rejected.view.submitted_result, undefined, id);
    const refused = await rejected.save();
    assert.equal(refused?.status, 400, id);
    const failure = refused.body as { code: string; text_key: string };
    assert.deepEqual([failure.code, failure.text_key], ["coding.invalid", errorKey], id);
    assert.equal(((await fixture.call(rejected.path + "/plan"))?.body as { plan: unknown }).plan, null, id);
  }
  await fixture.create("long-plan");
  const steps = Array.from({ length: 21 }, (_, i) => ({ title: "Step " + i, acceptance: "验收条件".repeat(300) + i }));
  const long = await run("long-plan", [{ ...proposal, steps }]);
  const adopted = await long.save();
  assert.equal(adopted?.status, 200, JSON.stringify(adopted?.body));
  assert.deepEqual((adopted.body as { content: { steps: unknown[] } }).content.steps, steps.map((step, i) => ({ id: `step-${i + 1}`, ...step })));
  const later = await run("valid", [{ ...proposal, steps: [] }]);
  assert.equal((await later.save())?.status, 400);
  const current = (await fixture.call(valid.path + "/plan"))?.body as { plan: { revision: number; content: unknown } };
  assert.deepEqual({ revision: current.plan.revision, content: current.plan.content }, saved!.body, "the malformed later round preserves the adopted draft");
});

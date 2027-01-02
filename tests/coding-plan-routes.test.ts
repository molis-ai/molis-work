import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";

// 115-10 through the real Host: what a plan names is read as the AI may read it, a plan goes back as the person left it, and the document made of it is remembered by the plan it was made of.

interface PlanBody { plan: { revision: number; source: { run_id: string }; document?: object; content: { steps: Array<{ id: string; title: string; note?: string; code?: object[]; revised?: object }> } } }

async function planning(t: TestContext) {
  let handed: object | undefined;
  const home = await codingProductHost(t, () => { const plan = handed; handed = undefined; return plan ? cogniaScriptedResponse({ name: "submit-result", input: plan }) : cogniaModelResponse("The plan is ready."); });
  const { project_id } = home.project, api = `/api/plugins/${CODING_PLUGIN_ID}/sessions`;
  const { session: { session_id: id } } = await home.web.post<{ session: { session_id: string } }>(`/projects/${project_id}${api}`, { title: "Plan" });
  const ask = <Body>(path: string, body?: object) => home.call<Body>(project_id, `${api}/${id}${path}`, body);
  return { ...home, ask, async write(task: string, plan: object, more: object = {}) {
    handed = plan;
    const started = await ask<{ run: { ref: AgentRunRef } }>("/runs", { task, intent: "plan", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model", ...more });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal((await home.ended(started.body.run.ref)).phase, "completed");
    const taken = await ask<object>("/plan", { run_id: started.body.run.ref.run_id });
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    return started.body.run.ref.run_id;
  }, plan: async () => (await ask<PlanBody>("/plan")).body.plan };
}

test("the code a plan names is read as the AI may read it, and said to have changed once it has", { timeout: 120_000 }, async t => {
  const { directory, ask, write, plan } = await planning(t);
  await mkdir(join(directory, "src"));
  await writeFile(join(directory, "src/a.ts"), "one\ntwo\nthree\nfour\n");
  await writeFile(join(directory, ".env"), "TOKEN=do-not-show\n");
  await writeFile(join(directory, "..", "outside.txt"), "not of this folder\n");
  const run = await write("Plan it.", { title: "Plan", summary: "What it comes to.", steps: [
    { title: "Change two lines", code: [{ path: join(directory, "src/a.ts"), from: 2, to: 3, instead: "TWO" }, { path: "./src/a.ts", from: 4, to: 90 }] },
    { title: "Elsewhere", code: [{ path: ".env", from: 1, to: 1 }, { path: "../outside.txt", from: 1, to: 1 }, { path: "src/new.ts" }] }, { title: "On this computer", code: [{ path: join(directory, "..", "outside.txt") }] }] });
  const code = async () => (await ask<{ code: Record<string, Array<{ path: string; state: string; lines?: string[] }>> }>(`/plan/code?run_id=${run}`)).body.code;
  const read = await code();
  assert.deepEqual(read["step-1"], [{ path: "src/a.ts", from: 2, to: 3, instead: "TWO", state: "same", lines: ["two", "three"] }, { path: "src/a.ts", from: 4, to: 5, state: "same", lines: ["four", ""] }]);
  assert.deepEqual(read["step-2"]!.map(({ path, state, lines }) => [path, state, lines]), [[".env", "unread", undefined], ["src/new.ts", "missing", undefined]]);
  assert.equal(read["step-3"], undefined, "a place outside the folder is not kept: it would only tell other devices of this computer's folders");
  const kept = JSON.stringify(await plan());
  for (const words of ["three", "do-not-show", "not of this folder", "outside.txt", directory]) assert.ok(!kept.includes(words), `the plan holds where the code is, and none of it: ${words}`);
  await writeFile(join(directory, "src/a.ts"), "one\ntwo!\nthree\nfour\n");
  assert.deepEqual((await code())["step-1"]!.map(({ state }) => state), ["changed", "same"], "only where it changed");
  assert.equal((await ask(`/plan/code?run_id=another`)).status, 400);
});

test("a plan goes back to the AI as the person left it, and what it is saved as is remembered until another plan takes its place", { timeout: 120_000 }, async t => {
  const { ask, write, plan, providerRequests } = await planning(t);
  const first = await write("Plan it.", { title: "Plan", summary: "What it comes to.", steps: [{ title: "Read", acceptance: "All of it is read" }, { title: "Write" }] });
  for (const change of [{ kind: "note", step: "step-2", text: "Leave the changelog alone 🟢" }, { kind: "title", step: "step-1", text: "Read twice" }]) assert.equal((await ask("/plan", { run_id: first, change })).status, 200);
  const saved = { run_id: first, of: "token", kind: "pages_document", id: "page-1" };
  assert.equal((await ask("/plan/document", { ...saved, run_id: "another" })).status, 400);
  assert.equal((await ask("/plan/document", saved)).status, 200);
  const now = await plan();
  assert.deepEqual(now.document, { kind: "pages_document", id: "page-1", title: "Plan", of: "token" });

  const stale = await ask<{ text_key: string }>("/runs", { task: "", intent: "plan", workspace_id: "main", provider_id: "fixture", model_id: "fixture-model", revise_plan: now.revision - 1 });
  assert.deepEqual([stale.status, stale.body.text_key], [400, "coding.server.plan-changed-view"]);
  const before = providerRequests.length;
  await write("", { title: "Plan", summary: "As before.", steps: [{ id: "step-1", title: "Read twice", acceptance: "All of it is read" }, { id: "step-2", title: "Write", acceptance: "The changelog is as it was", reply: "It stays." }] }, { revise_plan: now.revision });
  const sent = providerRequests.slice(before).join("\n");
  for (const words of ["Leave the changelog alone 🟢", "Read twice", "changed_by_person"]) assert.ok(sent.includes(words), words);
  const next = await plan();
  assert.notEqual(next.source.run_id, first);
  assert.equal(next.document, undefined, "the document was made of the plan before");
  assert.deepEqual(next.content.steps.map(({ id, title, note, revised }) => ({ id, title, note, revised })), [{ id: "step-1", title: "Read twice", note: undefined, revised: undefined },
    { id: "step-2", title: "Write", note: undefined, revised: { was: {}, note: "Leave the changelog alone 🟢", reply: "It stays." } }]);
});

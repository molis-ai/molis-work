import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { type Read, type Session, codingPage } from "./fixtures/coding-page.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

test("a branch of a conversation keeps what was set for it, shows the rounds it was given, and leaves the conversation as it was", { timeout: 120_000 }, async t => {
  const c = await codingPage(t, request => cogniaModelResponse(JSON.stringify(request).includes("换成下拉框") ? "换好了。" : "做好了。"));
  const id = await c.make();
  assert.equal((await c.refused(`/${id}/fork`, {})).body.code, "coding.nothing_finished");
  await c.round(id, "第一轮：做场次选择");
  await c.round(id, "第二轮：满员的不能选");
  await c.ok(`/${id}`, { draft: "还没发出去的话", expected_input_revision: (await c.read(id) as Read & { input_revision: number }).input_revision, budget: { tokens: 200_000 },
    configuration: { intent: "execute", provider_id: "fixture", model_id: "fixture-model", workspace_id: c.f.workspaceId } }, "PATCH");
  const first = (await c.ok<{ runs: { ref: AgentRunRef }[] }>(`/${id}/runs?limit=20`)).runs[0]!.ref, before = await c.read(id);

  const branch = (await c.ok<{ session: Session }>(`/${id}/fork`, { run_id: first.run_id })).session;
  assert.deepEqual([branch.untitled, branch.title], [true, ""], "its name is its own, and is not made up in storage");
  const fresh = await c.read(branch.session_id);
  assert.deepEqual([fresh.forked_from?.session?.session_id, fresh.forked_from?.rounds, fresh.run_count], [id, 1, 0]);
  assert.deepEqual(fresh.saved_history.runs.map(run => run.turns.filter(turn => turn.text).map(turn => turn.text)), [["第一轮：做场次选择", "做好了。"]]);
  assert.equal(fresh.configuration?.model_id, "fixture-model");
  assert.deepEqual([fresh.draft, fresh.budget], ["", null], "a draft and a token reminder stay where they were set");

  assert.equal((await c.round(branch.session_id, "换成下拉框")).phase, "completed");
  const sent = JSON.stringify(c.f.requests.at(-1));
  assert.ok(sent.includes("第一轮：做场次选择") && !sent.includes("第二轮：满员的不能选"));
  const grown = await c.read(branch.session_id), after = await c.read(id);
  assert.deepEqual([grown.run_count, grown.saved_history.total], [1, 1]);
  const held = await c.ok<Read>(`/${branch.session_id}?history=${grown.saved_history.state}`);
  assert.deepEqual([held.saved_history.runs, held.saved_history.total, held.runs.length], [[], 1, 1], "a page that shows them already is not sent them again");
  assert.deepEqual([after.run_count, after.draft, after.forked_from], [before.run_count, "还没发出去的话", undefined]);

  // The project's list says which conversation it is of and after which turn, so each side can lead to the other.
  const listed = await c.f.call<{ sessions: { session_id: string; forked_from?: { session_id?: string; run_id?: string } }[] }>(c.f.project.project_id, `/api/plugins/${builtinPluginUuid("coding")}/state`);
  assert.deepEqual(listed.body.sessions.map(session => [session.session_id, session.forked_from]).sort(), [[id, undefined], [branch.session_id, { session_id: id, run_id: first.run_id }]].sort());
  assert.equal(grown.forked_from?.apart, false, "both work in the one folder");

  // A branch of the branch shows both, each read where it was run.
  const again = (await c.ok<{ session: Session }>(`/${branch.session_id}/fork`, {})).session, both = await c.read(again.session_id);
  assert.deepEqual(both.saved_history.runs.map(run => run.turns[0]!.text), ["第一轮：做场次选择", "换成下拉框"]);
  assert.equal((await c.ok<Read>(`/${again.session_id}/runs?history_before=1&limit=20`)).saved_history.runs.length, 1, "and they are read a page at a time");

  await c.ok(`/${id}`, { archive: true }, "PATCH");
  assert.equal((await c.refused(`/${id}/fork`, {})).body.code, "coding.fork_archived");
  assert.equal((await c.read(branch.session_id)).saved_history.runs.length, 1, "what it was given stays readable");
});

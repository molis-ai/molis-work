/**
 * A helper the AI sent off in the background works on after the reply that sent it is over, for as long as the work it belongs to is allowed, and its end
 * has the conversation go on: in the Assistant and in Coding, as the app is put together (specs/work-line/contract-design.md §9).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { finishSteps } from "./fixtures/board-report.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

for (const who of ["the Assistant", "Coding"] as const) test(`S-agent-handout a helper goes on through all its steps after the reply that sent it is over, and the conversation goes on with what it found: ${who}`, { timeout: 180_000 }, async t => {
  const over = Promise.withResolvers<void>(), refused: string[] = [];
  t.after(() => over.resolve());
  let helper = 0, stepped = false, sent = false;
  const back: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, async request => {
    if (!request.tools?.length) return cogniaScriptedResponse(undefined, "{}");
    const said = JSON.stringify(request.messages);
    if (said.includes("CHECK_THE_FIGURES") && !said.includes("WRITE_THE_REPORT")) {
      if (++helper === 1) await over.promise;
      return helper < 4 ? cogniaScriptedResponse({ name: "find-capabilities", input: {} }) : cogniaScriptedResponse(undefined, "March is right.");
    }
    if (!said.includes("WRITE_THE_REPORT")) return cogniaScriptedResponse(undefined, "Nothing to do.");
    if (said.includes("March is right")) { back.push(request); const next = who === "Coding" ? finishSteps(request.messages) : undefined; return next ? cogniaScriptedResponse(next) : cogniaScriptedResponse(undefined, "Written."); }
    const why = /Take up a step for this with board-open first[^"\\]*/u.exec(said)?.[0];
    if (why && !stepped) { stepped = true; refused.push(why); return cogniaScriptedResponse({ name: "board-open", input: { id: "figures", title: "Check the figures", onFailure: "block-for-human" } }); }
    if (!sent || why && !said.includes("sub-")) { sent = true; return cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES of March.", idempotencyKey: "figures", background: true } } }); }
    return cogniaScriptedResponse(undefined, "The helper is on it.");
  }, { memoryExtractAside: true });
  const project = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const coding = async (task: string) => {
    const { session } = (await f.call<{ session: { session_id: string } }>(project, sessions, {})).body;
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `${sessions}/${session.session_id}/runs`, { task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return started.body.run.ref.session_id;
  };
  const adapter = () => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue"), runs = async (session_id: string) => {
    const view = await adapter().readSession({ runtime_id: "prologue", session_id });
    return Promise.all(view.runs.map(run => adapter().read(run)));
  };
  let session: string;
  if (who === "Coding") session = await coding("WRITE_THE_REPORT");
  else {
    // The project knows of something: what a reply is shown of it is held as long as anything is still sent for that reply.
    await coding("SAY_HELLO");
    await until(async () => (await f.call<{ states: Array<{ state: string }> }>(project, "/api/knowledge/states")).body.states.some(one => one.state === "ready"));
    const { body } = await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text: "WRITE_THE_REPORT", request_id: randomUUID(), workspace_id: f.workspaceId });
    session = await until(async () => (await f.call<{ work: { session_id?: string } }>(project, `/api/assistant/works/${body.work.work_id}`, undefined, "zh")).body.work.session_id);
  }
  await until(async () => (await runs(session))[0]?.ended_at && helper === 1);
  over.resolve();
  const next = await until(async () => { const all = await runs(session); return all[1]?.ended_at ? all : undefined; });
  assert.deepEqual([next.map(run => run.phase), helper], [["completed", "completed"], 4]);
  assert.ok(back.length, "the conversation is told what it found");
  // The Assistant's rounds always stand on a step of their work. Coding's holds one only once it takes one up, which is what would wait for the helper.
  assert.equal(refused.length, who === "Coding" ? 1 : 0);
});

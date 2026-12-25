import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PROVIDER_ID, memoryActions, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { createMemoryTold, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { grantMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";
import { memorySelectionAnswer } from "./fixtures/memory-selection-answer.js";

// MR-20, MR-24: what the person closes or forgets while a round runs is out of its next model request, and the round goes on to its answer.
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", NOTICES = "system.assistant/conversation/notices", BODY = "通知先写时间";
type Home = Awaited<ReturnType<typeof codingProductHost>>;
const closing: Record<string, (f: Home, memory_id: string) => Promise<unknown>> = {
  "the memory is forgotten": (f, memory_id) => f.web.post("/api/memory/forget", { memory_ids: [memory_id], operation_id: randomUUID() }),
  "its card is closed to this reader": f => f.web.post("/api/memory/card-readers", { card_id: NOTICES, reader: CODING, opens: false }),
  "this reader is switched off": f => f.web.post(`/projects/${f.project.project_id}/api/memory/readers`, { scope: "project", reader: CODING, allowed: false }),
};
/** A Coding round whose model asks for what `calls` say, one after the other; `during` runs before the second is answered. */
async function round(t: TestContext, calls: readonly Parameters<typeof cogniaScriptedResponse>[0][], during: (f: Home, memory_id: string) => Promise<unknown>) {
  const turns: string[] = []; let kept = "";
  const f: Home = await codingProductHost(t, async (request: CodingProviderRequest) => {
    if (memorySelectionAnswer(request)) return cogniaScriptedResponse({ name: "submit_answer", input: { positions: [] } });
    turns.push(JSON.stringify(request.messages));
    if (turns.length === 2) await during(f, kept);
    const call = calls[turns.length - 1];
    return call ? cogniaScriptedResponse(call) : cogniaModelResponse("核对完成。");
  }, { memoryExtractAside: true }), project = f.project.project_id;
  await grantMcpAction(f.web, { clientId: "agent:prologue", projectId: null, action: { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID } });
  kept = (await f.web.post<MemoryWriteResult>("/api/memory/items", { text: BODY, kind: "convention", spaces: [project], card_id: NOTICES })).memory!.memory_id;
  const created = await f.call<{ session: { session_id: string } }>(project, `/api/plugins/${CODING}/sessions`, { title: "活动通知" });
  const start = async () => {
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `/api/plugins/${CODING}/sessions/${created.body.session.session_id}/runs`, {
      task: "核对项目记忆里通知怎么写。", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return f.ended(started.body.run.ref);
  };
  return { f, turns, start };
}

for (const [what, close] of Object.entries(closing)) test(`${what} while a round carries it: the next request is without it, and the round finishes`, { timeout: 60_000 }, async t => {
  const call = { name: "read-capability", input: { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID, input: { query: "通知" } } };
  const { turns, start } = await round(t, [call, call], close), view = await start();
  assert.equal(view.phase, "completed", view.stop_reason ?? undefined);
  assert.deepEqual(turns.map(one => one.includes(BODY)), [false, true, false]);
});

// What a look-up put into a tool's answer cannot be taken back out of the round (116-4 has the runtime put it in): the round goes no further.
for (const [what, close] of Object.entries(closing)) test(`${what} after the round looked it up: nothing more is sent, the round says it was cut off, and the next one goes on`, { timeout: 60_000 }, async t => {
  const look = { name: "list-memories", input: { query: "通知" } }, { turns, start } = await round(t, [look, look], close), view = await start();
  assert.deepEqual([view.phase, view.stop_category], ["failed", "interrupted"], view.stop_reason ?? undefined);
  assert.deepEqual(turns.map(one => one.includes(BODY)), [false, true], "the request after it was never sent");
  assert.equal((await start()).phase, "completed");
});

test("what the AI changes itself, or the person changes in words only, does not stop its round; closing a place it was used in does", async t => {
  const env = await memoryServiceHome(t, { projects: ["here", "there"], told: createMemoryTold() }), service = await env.open();
  const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "ui", person: true }, session_id = "talk";
  const ai: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "assistant", session_id, spaces: ["*", "here"] };
  const write = async (text: string) => (await service.write(person, { text, spaces: ["here"] })).memory!.memory_id;
  const [a, b] = [await write("周报用短句"), await write("海报用蓝色")], stands = () => { try { service.assertTold(session_id); return true; } catch (error) { assert.equal((error as { code: string }).code, "memory.forbidden"); return false; } };
  service.tell(ai, [a, b]);
  await service.change(ai, { memory_id: a, action: "disable" }); await service.change(person, { memory_id: b, action: "update", text: "海报用深蓝" });
  assert.equal(stands(), true);
  await service.change(person, { memory_id: b, action: "spaces", spaces: ["there"] });
  assert.equal(stands(), false);
  service.roundBegins(session_id);
  assert.equal(stands(), true, "another round starts with nothing looked up");
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PROVIDER_ID, memoryActions, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { grantMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { memorySelectionAnswer } from "./fixtures/memory-selection-answer.js";

// MR-20, MR-24: what the person closes or forgets while a round runs is out of its next model request, and the round goes on to its answer.
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", NOTICES = "system.assistant/conversation/notices", BODY = "通知先写时间";
type Home = Awaited<ReturnType<typeof codingProductHost>>;
const closing: Record<string, (f: Home, memory_id: string) => Promise<unknown>> = {
  "the memory is forgotten": (f, memory_id) => f.web.post("/api/memory/forget", { memory_ids: [memory_id], operation_id: randomUUID() }),
  "its card is closed to this reader": f => f.web.post("/api/memory/card-readers", { card_id: NOTICES, reader: CODING, opens: false }),
  "this reader is switched off": f => f.web.post(`/projects/${f.project.project_id}/api/memory/readers`, { scope: "project", reader: CODING, allowed: false }),
};
for (const [what, close] of Object.entries(closing)) test(`${what} while a round carries it: the next request is without it, and the round finishes`, { timeout: 60_000 }, async t => {
  const turns: string[] = []; let kept = "";
  const f: Home = await codingProductHost(t, async (request: CodingProviderRequest) => {
    if (memorySelectionAnswer(request)) return cogniaScriptedResponse({ name: "submit_answer", input: { positions: [] } });
    turns.push(JSON.stringify(request.messages));
    if (turns.length === 2) await close(f, kept);
    return turns.length < 3 ? cogniaScriptedResponse({ name: "read-capability", input: { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID, input: { query: "通知" } } })
      : cogniaModelResponse("核对完成。");
  }, { memoryExtractAside: true }), project = f.project.project_id;
  await grantMcpAction(f.web, { clientId: "agent:prologue", projectId: null, action: { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID } });
  kept = (await f.web.post<MemoryWriteResult>("/api/memory/items", { text: BODY, kind: "convention", spaces: [project], card_id: NOTICES })).memory!.memory_id;
  const created = await f.call<{ session: { session_id: string } }>(project, `/api/plugins/${CODING}/sessions`, { title: "活动通知" });
  const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `/api/plugins/${CODING}/sessions/${created.body.session.session_id}/runs`, {
    task: "核对项目记忆里通知怎么写。", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const view = await f.ended(started.body.run.ref);
  assert.equal(view.phase, "completed", view.stop_reason ?? undefined);
  assert.deepEqual(turns.map(one => one.includes(BODY)), [false, true, false]);
});

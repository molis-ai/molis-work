import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import type { AgentRunRef, AgentSavedHistoryRun } from "@molis-ai/molis-work-contracts/services/agent-host";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { codingProductHost } from "./coding-product-host.js";

export type Session = { session_id: string; untitled: boolean; title: string; runtime_session_id: string | null; goal_id: string | null };
export type Read = { session: Session; runs: unknown[]; run_count: number; skills: unknown[]; configuration: { model_id: string } | null; budget: unknown; draft: string;
  forked_from?: { session: { session_id: string; title: string } | null; rounds: number; apart: boolean }; brought?: { title: string }[]; saved_history: { state: string; total: number; offset: number; runs: AgentSavedHistoryRun[] } };

/** Coding as its page calls it, over the real Host: only what the model answers is scripted. */
export async function codingPage(t: TestContext, respond: Parameters<typeof codingProductHost>[1]) {
  const f = await codingProductHost(t, respond, { memoryExtractAside: true }), at = `/api/plugins/${builtinPluginUuid("coding")}/sessions`, project = f.project.project_id;
  const ok = async <Output>(path: string, body?: unknown, method?: string): Promise<Output> => {
    const answer = await f.call<Output>(project, at + path, body, "zh", method);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  };
  // As the page sends what the person typed: with the original its protected route attests.
  const start = async (id: string, task: string) => (await ok<{ run: { ref: AgentRunRef } }>(`/${id}/runs`, { task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: task } })).run.ref;
  return { f, ok, start, refused: (path: string, body?: unknown) => f.call<{ code?: string }>(project, at + path, body, "zh"),
    make: async () => (await ok<{ session: Session }>("", {})).session.session_id, read: (id: string) => ok<Read>(`/${id}?window=20`),
    round: async (id: string, task: string) => f.ended(await start(id, task)) };
}

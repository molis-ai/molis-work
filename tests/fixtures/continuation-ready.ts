import assert from "node:assert/strict";
import type { AgentCollaborationPort, AgentCollaborationSessionView, AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { existingPartitionPluginHost, runningPluginPlatform, type LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";

const READY = ["eligible", "blocked", "needs-reconciliation"];

/**
 * The continuations of `project` that may go on (or are held for the person) within `timeoutMs`: what a test used to ask the
 * removed `awaitReady` for. The product hears of them from the runtime's start request (`serveStarts`); a test reads them back.
 */
export async function readyWithin(collaboration: Pick<AgentCollaborationPort, "read">, project: string, timeoutMs: number, exclude: readonly string[] = []): Promise<AgentCollaborationSessionView[]> {
  for (const deadline = Date.now() + timeoutMs; ;) {
    const found = (await collaboration.read(project)).filter(view => view.continuation && READY.includes(view.continuation.state) && !exclude.includes(view.continuation.request_key));
    if (found.length || Date.now() >= deadline) return found;
    await new Promise(resolve => setTimeout(resolve, Math.min(25, Math.max(1, deadline - Date.now()))));
  }
}

/**
 * For a test whose task graph is a table, the two ends of a session going on by itself. `tell` is the plugin's: the running platform has it
 * start the session's next round (`continueRound`), and this answers what the plugin answered or rejects as its start did. `asHome` is the
 * whole ask as the Home's starter makes it (apps/local-host/src/partition-plugin-host.ts), which reads a failed start for the runtime.
 */
export function continuationEvents(store: LocalProjectDatabase, projectId: string, pluginId = "4195638c-0ef3-4d89-9f95-e97baad5e8c8") {
  type Told = Pick<AgentCollaborationSessionView, "session_id" | "wait" | "continuation">;
  const asked = (view: Told) => ({ runtime_id: "prologue", session_id: view.session_id, request_key: view.continuation!.request_key, wait_id: view.wait!.wait_id });
  return {
    async tell(view: Told): Promise<AgentContinuationStartAnswer> {
      const platform = await runningPluginPlatform(store, projectId, pluginId), install_id = platform?.supervisor.state(pluginId)?.install_id;
      assert.ok(platform && install_id, "the plugin that owns the session runs");
      return platform.continueRound({ plugin_id: pluginId, install_id }, asked(view));
    },
    asHome: (home: string, view: Told, rounds_alone = 0): Promise<AgentContinuationStartAnswer> => existingPartitionPluginHost(home)!.continueRound({ ...asked(view), project_id: projectId,
      owner: { plugin_id: pluginId, install_id: pluginId }, taskboard_id: view.continuation!.taskboard_id, node_id: view.continuation!.node_id, rounds_alone }),
  };
}

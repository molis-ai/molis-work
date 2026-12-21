import { hasStorageBusinessFiles } from "@molis-ai/molis-work-storage";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { hostErrors } from "@molis-ai/molis-work-host-base";
import { ProjectDeletedDeferred, projectDeletedRegistrar } from "./project-deleted-hooks.js";
import { AGENT_SESSIONS_OWNER, agentSessionsOwnerWithoutService } from "./project-deleted-owners.js";

/**
 * A deleted project's AI conversations go from the Agent runtime with what they stored (command receipts, large outputs,
 * reviews), which would otherwise stay on the disk for good. Only the process that runs the runtime
 * clears them (as memory, `memory-project-deletion.ts`); any other leaves the step pending for it.
 */
export function registerAgentSessionsProjectDeletion(ports: {
  homeDirectory: string; agentHost: Pick<AgentHost, "adapter">;
  alive(): boolean; executes(): boolean; ready(): Promise<void>; started?(): Promise<void>;
}): () => void {
  let runtimeHere = false;
  void ports.started?.().then(() => { runtimeHere = true; }).catch(() => undefined);
  const executes = () => ports.executes() || runtimeHere;
  const runtimeExists = () => hasStorageBusinessFiles(agentRuntimeDirectory(ports.homeDirectory));
  const elsewhere = agentSessionsOwnerWithoutService(ports.homeDirectory);
  const whileRuntimeIsOurs = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); }
    catch (error) {
      if ((error as { code?: unknown }).code === "agent.storage_busy") throw new ProjectDeletedDeferred("Another process holds the agent sessions store and will resume cleanup");
      throw error;
    }
  };
  // The runtime is here and holds conversations: without its lifecycle nothing can clear them, and the step must not pass.
  const lifecycle = async () => {
    await ports.ready();
    const found = ports.agentHost.adapter("prologue").sessionLifecycle;
    if (!found) throw hostErrors.project_conversations_unremovable("Agent runtime cannot delete project sessions", { key: "common.error.project-conversations-unremovable" });
    return found;
  };
  return projectDeletedRegistrar(ports.homeDirectory).register({ ...AGENT_SESSIONS_OWNER, alive: ports.alive,
    check: async () => {
      if (!executes()) return elsewhere.check?.();
      if (runtimeExists()) await whileRuntimeIsOurs(lifecycle);
    },
    clear: async projectId => {
      if (!executes()) return elsewhere.clear(projectId);
      if (!runtimeExists()) return;
      await whileRuntimeIsOurs(async () => (await lifecycle()).removeProject(projectId));
    } });
}

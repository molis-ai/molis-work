import { hasStorageBusinessFiles } from "@molis-ai/molis-work-storage";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { hostErrors } from "./host-errors.js";
import { ProjectDeletedDeferred, projectDeletedHooksFor } from "./project-deleted-hooks.js";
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
      if ((error as { code?: unknown }).code === "agent.storage_busy") throw new ProjectDeletedDeferred("对话放在 Agent 执行服务里，而它正由另一个 Molis Work 进程使用；那个进程会接着清理，或关闭它后重试");
      throw error;
    }
  };
  // The runtime is here and holds conversations: without its lifecycle nothing can clear them, and the step must not pass.
  const lifecycle = async () => {
    await ports.ready();
    const found = ports.agentHost.adapter("prologue").sessionLifecycle;
    if (!found) throw hostErrors.project_conversations_unremovable("Agent 执行服务没有提供删对话的入口，这个项目的对话还在；这一步留着", undefined,
      { key: "common.error.project-conversations-unremovable" });
    return found;
  };
  return projectDeletedHooksFor(ports.homeDirectory).register({ ...AGENT_SESSIONS_OWNER, alive: ports.alive,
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

import { hasStorageBusinessFiles } from "@molis-ai/molis-work-storage";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { ProjectDeletedDeferred, projectDeletedHooksFor } from "./project-deleted-hooks.js";
import { AGENT_SESSIONS_OWNER, agentSessionsOwnerWithoutService } from "./project-deleted-owners.js";

/**
 * A deleted project's AI conversations go from the Agent runtime with what they stored (command receipts, large outputs,
 * reviews), which would otherwise hold their room in the runtime's pool for good. Only the process that runs the runtime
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
  return projectDeletedHooksFor(ports.homeDirectory).register({ ...AGENT_SESSIONS_OWNER, alive: ports.alive,
    check: () => executes() ? (runtimeExists() ? whileRuntimeIsOurs(() => ports.ready()) : undefined) : elsewhere.check?.(),
    clear: async projectId => {
      if (!executes()) return elsewhere.clear(projectId);
      if (!runtimeExists()) return;
      await whileRuntimeIsOurs(async () => {
        await ports.ready();
        await ports.agentHost.adapter("prologue").sessionLifecycle?.removeProject?.(projectId);
      });
    } });
}

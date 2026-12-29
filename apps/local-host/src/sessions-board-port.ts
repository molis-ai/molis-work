import { hostErrors } from "@molis-ai/molis-work-host-base";
import type { SessionBoardPort } from "@molis-ai/molis-work-service-sessions";
import type { AgentHostComposition } from "./agent-host-composition.js";
import { executorProviders } from "@molis-ai/molis-work-service-assistant";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { LOCAL_OWNER_PERMISSIONS, bindLocalWebActions } from "./local-web-actions.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

/** The task boards a followed session can go on: those of plugins that carry work, found by the protocol they publish. */
export function createHostSessionBoardPort(localHost: HostPersonEntry, homeDirectory: string, agents: () => AgentHostComposition | undefined, runner: () => LocalWebCatalogRunner | undefined): SessionBoardPort {
  return {
    async ready() {
      const service = agents();
      await service?.ready;
      const boards = service?.agentHost.adapter("prologue").conversationBoard;
      if (!boards) throw hostErrors.agent_runtime_unavailable("Agent runtime has no task board", { key: "common.error.unavailable" });
      return boards.followed;
    },
    async plugins(projectId) {
      const project = await runner()?.({ homeDirectory }, catalog => catalog.getProject(projectId));
      if (!project) return [];
      const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      return executorProviders(await bindLocalWebActions(localHost, reference, LOCAL_OWNER_PERMISSIONS).discover()).map(provider => provider.plugin_id);
    },
  };
}

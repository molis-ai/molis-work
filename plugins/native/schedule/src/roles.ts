import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/**
 * Every round runs this read-only role: project files through its host tools and, by the space's default, the project's read
 * queries through the available read actions. There is no per-task grant (D-23).
 */
export const SCHEDULE_READER_ROLE = "reader";

export const scheduleAgentManifest: AgentManifest = {
  roles: [
    {
      role_id: SCHEDULE_READER_ROLE,
      name: "只读执行",
      execution: "read-only",
      prompts: ["schedule-base", "schedule-reader"],
      host_tools: ["read-file", "search"],
    },
  ],
};

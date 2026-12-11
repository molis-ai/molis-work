import readNativeMarkdown from "./native-markdown.js";
import { SUBMIT_RESULT_TOOL, type AgentManifest, type AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { SCHEDULE_RESULT_SCHEMA } from "./reply.js";

const promptBody = (id: string) => readNativeMarkdown("prompts", id, ["en"]);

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
      host_tools: [SUBMIT_RESULT_TOOL, "read-file", "search"],
      result_schema: SCHEDULE_RESULT_SCHEMA,
    },
  ],
  prompts: [
    { prompt_id: "schedule-base", version: 2, layer: "base" },
    { prompt_id: "schedule-reader", version: 2 },
  ],
};

export const schedulePrompts: readonly AgentPromptText[] = [
  {
    prompt_id: "schedule-base",
    version: 2,
    layer: "base",
    ...promptBody("schedule-base"),
  },
  {
    prompt_id: "schedule-reader",
    version: 2,
    ...promptBody("schedule-reader"),
  },
];

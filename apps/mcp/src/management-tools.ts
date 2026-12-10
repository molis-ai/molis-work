import { TRUSTED_REVIEW_COMMAND_SCHEMA, TRUSTED_REVIEW_READ_SCHEMA } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { McpToolDefinition } from "./protocol.js";
import { V1_COMMON } from "./tool-schemas.js";
import { MANAGEMENT_REVIEW_TOOL_NAMES } from "./tool-dispatch.js";


export const MANAGEMENT_REVIEW_TOOLS: readonly McpToolDefinition[] = [
  { name: MANAGEMENT_REVIEW_TOOL_NAMES.read, description: "Reads a request the installation can still decide, with its original project and original action. This call neither approves nor executes anything.",
    inputSchema: { ...TRUSTED_REVIEW_READ_SCHEMA, properties: { ...V1_COMMON, ...TRUSTED_REVIEW_READ_SCHEMA.properties },
      required: ["project_id"] } },
  { name: MANAGEMENT_REVIEW_TOOL_NAMES.decide, description: "The person chooses the reviewed version and option returned by the previous request. The same operation ID returns the original decision.",
    inputSchema: { ...TRUSTED_REVIEW_COMMAND_SCHEMA, properties: { ...V1_COMMON, ...TRUSTED_REVIEW_COMMAND_SCHEMA.properties },
      required: ["project_id", ...TRUSTED_REVIEW_COMMAND_SCHEMA.required] } },
];

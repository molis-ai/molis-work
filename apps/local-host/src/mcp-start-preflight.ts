import { isRuntimeContextMcpTool, MOLIS_WORK_ACTION_TOOL_PREFIX } from "@molis-ai/molis-work-app-mcp";
import { isPlatformMcpTool, MCP_TOOLS } from "./mcp-platform-tools.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { mcpErrors } from "./mcp-errors.js";
import { catalogErrors } from "./project-catalog-contract.js";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
const errors = mcpErrors;

/** Discovery remains usable for repair/connection tools when an installed resident cannot be started. */
export function mcpResidentUnavailable(error: unknown): error is ActionError {
  return error instanceof ActionError && (error.kind === "unavailable"
    || ["actions.service_unavailable", "actions.home_required", "storage.owner.busy"].includes(error.code));
}

/** Reject invalid/management/forged context calls before discovery can have a startup side effect. */
export function assertMcpStartInput(audience: "runtime" | "management", name: string, input: Record<string, unknown>): void {
  if (typeof name !== "string" || !input || typeof input !== "object" || Array.isArray(input)) {
    throw new ActionError("actions.input_invalid", "Invalid MCP tool name or argument shape", { text_key: "common.error.invalid" });
  }
  if (audience === "runtime" && isPlatformMcpTool(name) && !isRuntimeContextMcpTool(name)) {
    throw errors.authority_denied("This Runtime may not call management tools", { key: "common.error.forbidden" });
  }
  const definition = MCP_TOOLS.find(tool => tool.name === name);
  if (!definition && (!name.startsWith(MOLIS_WORK_ACTION_TOOL_PREFIX) || !/^[a-zA-Z0-9_.-]{1,128}$/.test(name))) {
    throw errors.tool_unknown("Unknown MCP tool", { key: "common.error.not-found" });
  }
  if (definition && isRuntimeContextMcpTool(name)) {
    const properties = definition.inputSchema.properties;
    const fields = properties && typeof properties === "object" ? Object.keys(properties) : [];
    if (Object.keys(input).some(key => !fields.includes(key))) throw errors.unexpected_field("The connection tool has fields that are not allowed; the host provides identity and startup configuration", { key: "common.error.invalid" });
  }
  if (definition && name === "molis_work_v1_project_delete" && input.delete_confirmed !== true) {
    throw catalogErrors.delete_confirmation_required("Deleting a project requires explicit confirmation", { key: "workbench.project-settings.error.confirm-deletion" });
  }
  if (definition) assertActionInput(definition.inputSchema, input);
}

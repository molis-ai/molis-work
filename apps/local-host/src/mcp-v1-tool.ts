import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import type { MolisWorkRuntimeConnection } from "@molis-ai/molis-work-contracts/platform/app-host";
import { dispatchMcpProjectTool, type McpPresentationErrorFactory } from "@molis-ai/molis-work-app-mcp";
import { readProductEnv } from "@molis-ai/molis-work-storage";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { namedDatabasePath, prepareLocalProjectStorage } from "./project-storage.js";
import { ActionError, ACTION_ERROR_TEXT_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import { mcpErrorKind, mcpErrors } from "./mcp-errors.js";
import { bindStandaloneReviewActions, catalogManagementProject, residentManagementActions } from "./management-action-client.js";
import path from "node:path";
import { modelUncertainDelivery } from "./resident-host-request.js";

/** A management call whose result is unknown: the model behind the management MCP reads this. */
const managementUncertain = modelUncertainDelivery("Check the result by its call number first; do not start another management operation.");

export const createPresentationError: McpPresentationErrorFactory = (code, message, details) => {
  const kind = mcpErrorKind(code);
  return new ActionError(code, message, { text_key: ACTION_ERROR_TEXT_KEYS[kind ?? "invalid"], ...(kind ? { kind } : {}), ...(details ? { details } : {}) });
};

/** Who is calling a v1 project tool, and on what. A Runtime call runs in its bound project; a management call names its own database. */
interface McpV1ToolCaller {
  localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects;
  audience: "runtime" | "management";
  /** The Runtime's bound project; null for the management audience. */
  runtimeConnection: MolisWorkRuntimeConnection | null;
  resident?: { home: string; origin: string; controlToken?:string; signal?: AbortSignal; ensureResident?(): Promise<void> };
}

/**
 * Resolves the database and project a v1 project tool call runs against, opens the Host Client for it, and dispatches the tool.
 * A Runtime call uses its connection and nothing in its arguments; a management call names `database_path` (or has
 * MOLIS_WORK_DATABASE) and may name `project_id`. There is no default path.
 */
export async function callMcpV1Tool(caller: McpV1ToolCaller, name: string, arguments_: Record<string, unknown>): Promise<string> {
  const { audience, runtimeConnection } = caller;
  const location = audience === "runtime"
    ? runtimeConnection!.databasePath
    : namedDatabasePath(arguments_.database_path) ?? namedDatabasePath(readProductEnv("DATABASE"));
  if (!location) {
    throw mcpErrors.path_required("Missing management database path", { key: "common.error.invalid" });
  }
  if (audience === "management" && caller.resident?.ensureResident) {
    // The production MCP forwards even validation to this Home; it never prepares or opens a local project/catalog.
    return dispatchMcpProjectTool(residentManagementActions({ home: caller.resident.home, origin: caller.resident.origin, controlToken:caller.resident.controlToken, signal: caller.resident.signal,
      ensureResident: caller.resident.ensureResident, databasePath: path.resolve(location), uncertain: managementUncertain,
      projectId: String(arguments_.project_id), fallback: () => { throw new ActionError("actions.service_unavailable", "The production MCP does not run management operations locally", { text_key: "common.error.unavailable" }); } }),
      name, arguments_, { audience, createError: createPresentationError });
  }
  const storage = prepareLocalProjectStorage(location, "existing");
  const { databasePath } = storage;
  if (storage.status === "missing") {
    throw mcpErrors.not_found("Management database not found", { key: "workbench.mcp-access.project-gone" });
  }
  const projectId = String(
    audience === "runtime"
      ? runtimeConnection!.projectId
      : arguments_.project_id ?? `database:${databasePath}`,
  );
  let reference = molisWorkHostProjectReference({
    databasePath,
    projectId,
  });
  const fallback = () => bindStandaloneReviewActions(caller.localHost, reference, caller.resident?.signal);
  const owned = audience === "management" && caller.resident ? catalogManagementProject(caller.resident.home, databasePath) : undefined;
  if (owned && owned.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "The management request does not match the project registered in the Home", { text_key: "common.error.forbidden" });
  if (owned) reference = molisWorkHostProjectReference({ databasePath: owned.database_path, projectId: owned.project_id });
  if (!owned) await caller.localHost.client(reference).withScope(() => undefined);
  const actions = audience !== "management" ? null : owned && caller.resident ? residentManagementActions({
    home: caller.resident.home, origin: caller.resident.origin, controlToken:caller.resident.controlToken, signal: caller.resident.signal,
    databasePath: owned.database_path, projectId: owned.project_id, fallback, uncertain: managementUncertain }) : fallback();

  return dispatchMcpProjectTool(actions, name, arguments_, {
    audience,
    createError: createPresentationError,
  });
}

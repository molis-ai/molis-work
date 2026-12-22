import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { dispatchMcpProjectTool, formatMcpToolError, handleMcpMessage, MCP_SERVER_INFO, type McpPresentationErrorFactory, type McpToolCallContext, type McpToolList, type McpToolResult } from "@molis-ai/molis-work-app-mcp";
import { ActionError, ACTION_ERROR_TEXT_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkRuntimeConnection } from "@molis-ai/molis-work-contracts/platform/app-host";
import { newCallId, recordedCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { responseWords } from "@molis-ai/molis-work-plugin-sdk";
import { localizeWebErrorMessage, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { readProductEnv } from "@molis-ai/molis-work-storage";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { bindStandaloneReviewActions, catalogManagementProject, residentManagementActions } from "./management-action-client.js";
import { mcpErrorKind, mcpErrors } from "./mcp-authority.js";
import type { EnsureMcpResidentHost } from "./mcp-resident-start.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { namedDatabasePath, prepareLocalProjectStorage } from "./catalog-lookup.js";
import { modelUncertainDelivery } from "./resident-host-request.js";

export { formatMcpToolError };

/** Where a tool result names the operation that made it so a person can look it up under 「设置 › 诊断」. */
const MCP_CALL_ID_META_KEY = "molis-work/callId";

/** A successful result as the client sees it: with the number of its operation in `_meta` when the operation left a row, else unchanged. */
export function withCallIdMeta(result: string | McpToolResult): string | McpToolResult {
  const id = recordedCallId();
  if (!id) return result;
  const base: McpToolResult = typeof result === "string" ? { content: [{ type: "text", text: result }], isError: false } : result;
  return { ...base, _meta: { ...base._meta, [MCP_CALL_ID_META_KEY]: id } };
}

/** A management call whose result is unknown: the model behind the management MCP reads this. */
const managementUncertain = modelUncertainDelivery("Check the result by its call number first; do not start another management operation.");

export const createPresentationError: McpPresentationErrorFactory = (code, message, details) => {
  const kind = mcpErrorKind(code);
  return new ActionError(code, message, { text_key: ACTION_ERROR_TEXT_KEYS[kind ?? "invalid"], ...(kind ? { kind } : {}), ...(details ? { details } : {}) });
};

interface McpV1ToolCaller {
  localHost: HostPersonEntry;
  audience: "runtime" | "management";
  runtimeConnection: MolisWorkRuntimeConnection | null;
  resident?: { home: string; origin: string; controlToken?: string; signal?: AbortSignal; ensureResident?(): Promise<void> };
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
  if (!location) throw mcpErrors.path_required("Missing management database path", { key: "common.error.invalid" });
  if (audience === "management" && caller.resident?.ensureResident) {
    // The production MCP forwards even validation to this Home; it never prepares or opens a local project/catalog.
    return dispatchMcpProjectTool(residentManagementActions({
      home: caller.resident.home, origin: caller.resident.origin, controlToken: caller.resident.controlToken, signal: caller.resident.signal,
      ensureResident: caller.resident.ensureResident, databasePath: path.resolve(location), uncertain: managementUncertain,
      projectId: String(arguments_.project_id),
      fallback: () => { throw new ActionError("actions.service_unavailable", "The production MCP does not run management operations locally", { text_key: "common.error.unavailable" }); },
    }), name, arguments_, { audience, createError: createPresentationError });
  }
  const storage = prepareLocalProjectStorage(location, "existing");
  const { databasePath } = storage;
  if (storage.status === "missing") throw mcpErrors.not_found("Management database not found", { key: "workbench.mcp-access.project-gone" });
  const projectId = String(audience === "runtime" ? runtimeConnection!.projectId : arguments_.project_id ?? `database:${databasePath}`);
  let reference = molisWorkHostProjectReference({ databasePath, projectId });
  const fallback = () => bindStandaloneReviewActions(caller.localHost, reference, caller.resident?.signal);
  const owned = audience === "management" && caller.resident ? catalogManagementProject(caller.resident.home, databasePath) : undefined;
  if (owned && owned.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "The management request does not match the project registered in the Home", { text_key: "common.error.forbidden" });
  if (owned) reference = molisWorkHostProjectReference({ databasePath: owned.database_path, projectId: owned.project_id });
  if (!owned) await caller.localHost.client(reference).withScope(() => undefined);
  const actions = audience !== "management" ? null : owned && caller.resident ? residentManagementActions({
    home: caller.resident.home, origin: caller.resident.origin, controlToken: caller.resident.controlToken, signal: caller.resident.signal,
    databasePath: owned.database_path, projectId: owned.project_id, fallback, uncertain: managementUncertain,
  }) : fallback();
  return dispatchMcpProjectTool(actions, name, arguments_, { audience, createError: createPresentationError });
}

const requests = new AsyncLocalStorage<{ signal?: AbortSignal; resident?: { key: string; promise: Promise<void> } }>();

/** Cancellation is supplied by the transport, never by JSON arguments or metadata. */
export function mcpRequestSignal(...lifetimes: AbortSignal[]): AbortSignal {
  const request = requests.getStore()?.signal;
  return AbortSignal.any(request ? [...lifetimes, request] : lifetimes);
}

/** Discovery and restore share one startup attempt/budget, including its failure, for this request. */
export function ensureMcpRequestResident(ensure: EnsureMcpResidentHost | undefined, home: string, origin: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (!ensure) return Promise.resolve();
  const request = requests.getStore(), key = `${home}\n${origin}`;
  if (request?.resident?.key === key) return request.resident.promise;
  const promise = ensure(home, origin, signal);
  if (request) request.resident = { key, promise };
  return promise;
}

export function mcpResidentManagement(ensure: EnsureMcpResidentHost | undefined, home: string, origin: string, signal: AbortSignal, controlToken?: string) {
  return { home, origin, signal, controlToken, ...(ensure ? { ensureResident: () => ensureMcpRequestResident(ensure, home, origin, signal) } : {}) };
}

/**
 * The words an MCP client reads for a failure, in the Home's language (decision 97): the words the failure names, else the words the answering
 * Host already chose for a refusal it forwarded, else its code's or kind's shared sentence (an uncoded failure reads `common.error.internal`).
 * Never the developer's message, never a bare key.
 */
export function mcpFailureWords(error: unknown, locale: string | null): string {
  return resolveActionErrorText(error, locale) ?? responseWords(error) ?? localizeWebErrorMessage(error, "common.error.internal", locale);
}

export function handleLocalMcpRequest(message: Record<string, unknown>, signal: AbortSignal | undefined, ports: {
  tools(context: McpToolCallContext): Promise<McpToolList>;
  callTool(name: string, input: Record<string, unknown>, context: McpToolCallContext): Promise<string | McpToolResult>;
  /** The words a failure reads as, in the Home's language, in place of the developer's message (`mcpFailureWords`). */
  words(error: unknown): string;
}): Promise<Record<string, unknown> | null> {
  // The Host creates the operation number; a client's metadata cannot supply it.
  return requests.run({ signal }, () => withCallId(newCallId(), async () => {
    signal?.throwIfAborted();
    const reply = await handleMcpMessage(message, {
      serverInfo: MCP_SERVER_INFO,
      listTools: ports.tools,
      callTool: async (name, input, context) => withCallIdMeta(await ports.callTool(name, input, context)),
      formatToolError: error => formatMcpToolError(error, recordedCallId(), ports.words(error)),
    });
    if (message.method === "tools/list") signal?.throwIfAborted();
    return reply;
  }));
}

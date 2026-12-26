import path from "node:path";
import {
  actionMcpToolDefinition,
  actionMcpToolNames,
  isPlatformMcpTool as isOwnPlatformTool,
  isRuntimeContextMcpTool,
  MOLIS_WORK_ACTION_TOOL_PREFIX,
  platformMcpTools,
  RUNTIME_MCP_TOOLS,
  type McpToolCallContext,
  type McpToolDefinition,
} from "@molis-ai/molis-work-app-mcp";
import { ActionError, defineErrorCodes, type ActionErrorKind, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkRuntimeConnection, MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginContextReader, PluginContextValue } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { catalogErrors } from "./catalog-lookup.js";
import type { RuntimeProjectConnection } from "./runtime-context.js";

/**
 * Every `mcp.*` code and its kind, declared once: the throw sites raise through `mcpErrors`, and the one factory that builds an
 * error from a code string (`createPresentationError`) looks the kind up in the same table.
 */
const MCP_ERROR_KINDS = {
  action_revoked: "forbidden", permission_revoked: "forbidden", personal_confirmation_pending: "forbidden", authority_denied: "forbidden", tool_unknown: "not_found",
  unexpected_field: "invalid", startup_entry_missing: "unavailable", startup_failed: "unavailable",
  grant_invalid: "invalid",
  context_host_missing: "invalid", runtime_identity_missing: "invalid",
  context_changed: "invalid", context_refresh_required: "conflict", tool_disabled: "unavailable", connection_incomplete: "unavailable",
  not_found: "not_found", path_required: "invalid", url_invalid: "invalid", runtime_decide_unsupported: "invalid",
} as const satisfies Readonly<Record<string, ActionErrorKind>>;

export type McpErrorReason = keyof typeof MCP_ERROR_KINDS;

/** The one raiser per code; every throw site in the Host raises through this declaration. */
export const mcpErrors = defineErrorCodes("mcp", MCP_ERROR_KINDS);

/** What the declaration says a code's kind is; undefined for a code nobody declared. */
export function mcpErrorKind(code: string): ActionErrorKind | undefined {
  if (!code.startsWith("mcp.")) return undefined;
  const reason = code.slice("mcp.".length);
  return Object.hasOwn(MCP_ERROR_KINDS, reason) ? MCP_ERROR_KINDS[reason as McpErrorReason] : undefined;
}

/** Every platform tool a management client lists: the review tools and the connection tools. No plugin declares management tools (44B). */
export const MCP_TOOLS: readonly McpToolDefinition[] = platformMcpTools();

/** A tool the platform lists itself, which a Runtime must not take for an unknown action tool. */
export function isPlatformMcpTool(name: string): boolean {
  return isOwnPlatformTool(name);
}

/** The MCP client and, when the Runtime host declares one, the Session of the call: the actor a receipt names. */
export const runtimeActorId = (clientId: string, runtimeSessionId: string | null): string => runtimeSessionId ? `${clientId}:${runtimeSessionId}` : clientId;

/** The Session a Runtime call is made in, as an audit actor; null when the host declares no stable Session. */
export function runtimeSessionActor(host: MolisWorkRuntimeContextHost | null, callContext: McpToolCallContext): string | null {
  const runtimeId = host?.runtimeContext.runtime_id?.trim();
  const sessionId = host && runtimeId ? stableRuntimeSessionId(host, callContext) : null;
  return runtimeId && sessionId ? `runtime:${runtimeId}:${sessionId}` : null;
}

/**
 * Who a connection tool (bind, unbind, reject a suggestion, create and bind, delete a project) acts as: the MCP client
 * (`runtime:<runtime_id>`) and, when the host declares a stable Session for the call, that Session after it.
 */
export function runtimeConnectionIdentity(
  host: MolisWorkRuntimeContextHost | null,
  callContext: McpToolCallContext,
): { client_id: string; runtime_session_id: string | null; actor_id: string } {
  const runtimeId = host?.runtimeContext.runtime_id?.trim();
  if (!host || !runtimeId) {
    throw mcpErrors.runtime_identity_missing("Missing trusted runtime identity", { key: "workbench.mcp-access.error.reconnect" });
  }
  const clientId = `runtime:${runtimeId}`;
  const sessionId = stableRuntimeSessionId(host, callContext);
  return { client_id: clientId, runtime_session_id: sessionId, actor_id: runtimeActorId(clientId, sessionId) };
}

function stableRuntimeSessionId(host: MolisWorkRuntimeContextHost, callContext: McpToolCallContext): string | null {
  const fromCall = callContext.runtimeSessionId?.trim();
  if (fromCall) return fromCall;
  const fromNative = host.nativeRuntimeSessionId?.trim();
  if (fromNative) return fromNative;
  if (host.runtimeContext.host_declares_stable) {
    const stable = host.runtimeContext.stable_work_context_id?.trim();
    if (stable) return stable;
  }
  return null;
}

interface AssembledMcpTool {
  readonly definition: McpToolDefinition;
  readonly source: "platform" | "action";
  readonly scope: "home" | "project" | "platform";
  /** The action a tool of source `action` invokes. */
  readonly action?: ActionView;
}

interface AssembleMcpCatalogInput {
  readonly audience: "runtime" | "management";
  /** Already filtered by the common service for this authenticated caller. */
  readonly actions?: readonly ActionView[];
  readonly actionToolName?: (reference: ActionReference) => string;
  /** Exact references already accepted by the authenticated client's grant resolver. */
  readonly authorized_actions?: readonly ActionReference[];
}

export interface AssembledMcpCatalog {
  readonly tools: McpToolDefinition[];
  readonly entries: AssembledMcpTool[];
  readonly home_scoped_names: ReadonlySet<string>;
  readonly known_names: ReadonlySet<string>;
}

export function findAssembledMcpTool(catalog: AssembledMcpCatalog, name: string): AssembledMcpTool | undefined {
  return catalog.entries.find(entry => entry.definition.name === name);
}

const sameAction = (left: ActionReference, right: ActionReference) =>
  left.capability_id === right.capability_id && left.provider_id === right.provider_id;

export function assembleMcpCatalog(input: AssembleMcpCatalogInput): AssembledMcpCatalog {
  const platformTools = input.audience === "management" ? MCP_TOOLS : RUNTIME_MCP_TOOLS;
  const entries: AssembledMcpTool[] = platformTools.map(definition => ({ definition, source: "platform", scope: "platform" }));
  const known = new Set<string>(MCP_TOOLS.map(tool => tool.name));
  // A name two providers' actions share (or a platform tool's) is given to neither: each carries its provider (W1-f), and listing goes on.
  const named = actionMcpToolNames(input.actions ?? [], input.actionToolName, new Set([...known, ...platformTools.map(tool => tool.name)]));
  for (const [name, { view: action, qualified }] of named) {
    const definition = actionMcpToolDefinition(action, name, { qualified });
    known.add(name);
    const reference = { capability_id: action.capability_id, provider_id: action.provider.provider_id };
    if (!(input.authorized_actions ?? []).some(granted => sameAction(granted, reference))) continue;
    entries.push({ definition, source: "action", scope: action.action.scope, action });
  }
  const homeScoped = new Set<string>(entries
    .filter(entry => entry.scope === "home" || isRuntimeContextMcpTool(entry.definition.name))
    .map(entry => entry.definition.name));
  return { tools: entries.filter(entry => entry.source === "platform" || entry.action?.availability.available).map(entry => entry.definition), entries, home_scoped_names: homeScoped, known_names: known };
}

/**
 * Discovery remains usable for repair/connection tools when an installed resident cannot be started. A client that was never connected is
 * not that case: the resident is there, no connection tool can give it a credential, and only the person can connect it in settings.
 */
export function mcpResidentUnavailable(error: unknown): error is ActionError {
  return error instanceof ActionError && error.code !== "actions.connection_required" && (error.kind === "unavailable"
    || ["actions.service_unavailable", "actions.home_required", "storage.owner.busy"].includes(error.code));
}

/** Reject invalid/management/forged context calls before discovery can have a startup side effect. */
export function assertMcpStartInput(audience: "runtime" | "management", name: string, input: Record<string, unknown>): void {
  if (typeof name !== "string" || !input || typeof input !== "object" || Array.isArray(input)) {
    throw new ActionError("actions.input_invalid", "Invalid MCP tool name or argument shape", { text_key: "common.error.invalid" });
  }
  if (audience === "runtime" && isPlatformMcpTool(name) && !isRuntimeContextMcpTool(name)) {
    throw mcpErrors.authority_denied("This Runtime may not call management tools", { key: "common.error.forbidden" });
  }
  const definition = MCP_TOOLS.find(tool => tool.name === name);
  if (!definition && (!name.startsWith(MOLIS_WORK_ACTION_TOOL_PREFIX) || !/^[a-zA-Z0-9_.-]{1,128}$/.test(name))) {
    throw mcpErrors.tool_unknown("Unknown MCP tool", { key: "common.error.not-found" });
  }
  if (definition && isRuntimeContextMcpTool(name)) {
    const properties = definition.inputSchema.properties;
    const fields = properties && typeof properties === "object" ? Object.keys(properties) : [];
    if (Object.keys(input).some(key => !fields.includes(key))) {
      throw mcpErrors.unexpected_field("The connection tool has fields that are not allowed; the host provides identity and startup configuration", { key: "common.error.invalid" });
    }
  }
  if (definition && name === "molis_work_v1_project_delete" && input.delete_confirmed !== true) {
    throw catalogErrors.delete_confirmation_required("Deleting a project requires explicit confirmation", { key: "workbench.project-settings.error.confirm-deletion" });
  }
  if (definition) assertActionInput(definition.inputSchema, input);
}

interface McpAuthorityState {
  audience: "runtime" | "management";
  connectionState: RuntimeProjectConnection;
  runtimeConnection: MolisWorkRuntimeConnection | null;
  runtimeContextHost: MolisWorkRuntimeContextHost | null;
}

const EMPTY_TOOL_CALL_CONTEXT: McpToolCallContext = { runtimeSessionId: null, runtimeSessionIdSource: null };

function homeScoped(name: string, catalog: AssembledMcpCatalog | undefined): boolean {
  return isRuntimeContextMcpTool(name) || (catalog?.home_scoped_names.has(name) ?? false);
}

function runtimeSurface(name: string, catalog: AssembledMcpCatalog | undefined): boolean {
  return isRuntimeContextMcpTool(name) || (catalog?.entries.some(entry => entry.definition.name === name) ?? false);
}

export function assertMcpToolAllowed(
  state: McpAuthorityState,
  name: string,
  callContext: McpToolCallContext,
  catalog?: AssembledMcpCatalog,
): void {
  if (catalog && !catalog.entries.some(entry => entry.definition.name === name)) {
    const known = catalog.known_names.has(name) || isPlatformMcpTool(name);
    if (!known) throw mcpErrors.tool_unknown("Unknown MCP tool", { key: "common.error.not-found" });
    if (state.audience === "runtime" && isPlatformMcpTool(name) && !isRuntimeContextMcpTool(name)) {
      throw mcpErrors.authority_denied("Management tool unavailable to Runtime callers", { key: "common.error.forbidden" });
    }
    throw mcpErrors.tool_disabled("MCP tool disabled", { key: "common.error.unavailable" });
  }
  if (state.audience === "management") return;
  if (!runtimeSurface(name, catalog)) {
    throw mcpErrors.authority_denied("Tool unavailable to Runtime callers", { key: "common.error.forbidden" });
  }
  if (homeScoped(name, catalog)) {
    requireMcpRuntimeContextHost(state, callContext);
    return;
  }
  assertMcpProjectConnected(state, callContext);
}

/** Named calls, including refusals for withdrawn tools, belong to the same bound project as listed tools. */
export function assertMcpProjectConnected(state: McpAuthorityState, callContext: McpToolCallContext): void {
  if (state.audience === "management") return;
  if (!state.connectionState.explicit) {
    const host = requireMcpRuntimeContextHost(state, callContext);
    if (state.connectionState.observe(host.runtimeContext) === "refresh_required") {
      throw mcpErrors.context_refresh_required("MCP context needs a refresh", { key: "common.error.conflict" }, {
        next_action: "context_resolve_then_retry",
        requires_bind: false,
        requires_user_confirmation: false,
        retry_same_idempotency_key: true,
        retry_when_context_status: "bound",
      });
    }
  }
  if (!state.runtimeConnection) {
    throw mcpErrors.connection_incomplete("No MCP project connection", { key: "common.error.connection-required" });
  }
}

export function requireMcpRuntimeContextHost(
  state: Pick<McpAuthorityState, "runtimeContextHost">,
  callContext: McpToolCallContext = EMPTY_TOOL_CALL_CONTEXT,
): MolisWorkRuntimeContextHost {
  if (!state.runtimeContextHost) {
    throw mcpErrors.context_host_missing("Missing MCP runtime context host (MOLIS_WORK_RUNTIME_ID is not set; connect this tool from Settings -> External AI Tools)", { key: "workbench.mcp-access.error.context-host-missing" });
  }
  if (!callContext.runtimeSessionId) return state.runtimeContextHost;
  return {
    ...state.runtimeContextHost,
    nativeRuntimeSessionId: callContext.runtimeSessionId,
    runtimeContext: {
      ...state.runtimeContextHost.runtimeContext,
      stable_work_context_id: callContext.runtimeSessionId,
      host_declares_stable: true,
    },
  };
}

type WorkspaceFolderFact = { readonly canonical_path: string; readonly display_name?: string | null; readonly default?: boolean; readonly state?: string };
type WorkspaceCatalogRunner = <T>(
  options: { homeDirectory: string },
  operation: (catalog: { projectDirectories(projectId: string): { directories: readonly WorkspaceFolderFact[] } }) => T | Promise<T>,
) => Promise<T>;

/** Formats one project folder fact as the `system.context` `workspace` item; null when absent. */
export function workspaceContextValue(folder: WorkspaceFolderFact | null | undefined): PluginContextValue<"workspace"> | null {
  if (!folder?.canonical_path) return null;
  return { name: folder.display_name?.trim() || path.basename(folder.canonical_path), path: folder.canonical_path };
}

/** Picks the project's live default working folder (falling back to the first non-missing folder) as `context.workspace.read` value. */
export function workspaceContextFromDirectories(directories: readonly WorkspaceFolderFact[]): PluginContextValue<"workspace"> | null {
  const chosen = directories.find(entry => entry.default && entry.state !== "missing")
    ?? directories.find(entry => entry.state !== "missing");
  return workspaceContextValue(chosen);
}

/** Lazily resolves the bound project's working folder from the Home catalog; never throws or logs folder contents. */
export async function projectWorkspaceContext(
  withCatalog: WorkspaceCatalogRunner | undefined,
  homeDirectory: string | undefined,
  projectId: string | null | undefined,
): Promise<PluginContextValue<"workspace"> | null> {
  if (!withCatalog || !homeDirectory || !projectId) return null;
  try {
    return await withCatalog({ homeDirectory }, catalog => workspaceContextFromDirectories(catalog.projectDirectories(projectId).directories));
  } catch {
    return null;
  }
}

/**
 * Project-scoped `workspace` `context_reader` for MCP and workflow entries (`S-plugin-context`): lazily resolves the
 * project's current working folder only when a plugin invokes `context.workspace.read` (still gated by UPS and zero-content observation).
 */
export function workspaceContextReader(
  readWorkspace: () => PluginContextValue<"workspace"> | null | Promise<PluginContextValue<"workspace"> | null>,
): PluginContextReader {
  return { workspace: () => readWorkspace() };
}

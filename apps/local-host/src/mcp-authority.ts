import { mcpErrors } from "./mcp-errors.js";
import { readErrorWord } from "./ui-error-words.js";
import { isRuntimeContextMcpTool, type McpToolCallContext } from "@molis-ai/molis-work-app-mcp";
import { isPlatformMcpTool } from "./mcp-platform-tools.js";
import type { MolisWorkRuntimeConnection, MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { RuntimeProjectConnection } from "./runtime-project-connection.js";
import type { AssembledMcpCatalog } from "./mcp-catalog.js";

type MolisWorkMcpToolCallContext = McpToolCallContext;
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
  callContext: MolisWorkMcpToolCallContext,
  catalog?: AssembledMcpCatalog,
): void {
  if (catalog && !catalog.entries.some(entry => entry.definition.name === name)) {
    const known = catalog.known_names.has(name) || isPlatformMcpTool(name);
    if (!known) {
      throw mcpErrors.tool_unknown(`${readErrorWord("common.error.not-found")}: ${name}`, undefined, { key: "common.error.not-found" });
    }
    if (state.audience === "runtime" && isPlatformMcpTool(name) && !isRuntimeContextMcpTool(name)) {
      throw mcpErrors.authority_denied(
        `${readErrorWord("common.error.forbidden")}: ${name}`,
        undefined,
        { key: "common.error.forbidden" },
      );
    }
    throw mcpErrors.tool_disabled(`${readErrorWord("common.error.unavailable")}: ${name}`, undefined, { key: "common.error.unavailable" });
  }
  if (state.audience === "management") return;
  if (!runtimeSurface(name, catalog)) {
    throw mcpErrors.authority_denied(
      `${readErrorWord("common.error.forbidden")}: ${name}`,
      undefined,
      { key: "common.error.forbidden" },
    );
  }
  if (homeScoped(name, catalog)) {
    requireMcpRuntimeContextHost(state, callContext);
    return;
  }
  assertMcpProjectConnected(state, callContext);
}

/** Named calls, including refusals for withdrawn tools, belong to the same bound project as listed tools. */
export function assertMcpProjectConnected(state: McpAuthorityState, callContext: MolisWorkMcpToolCallContext): void {
  if (state.audience === "management") return;
  if (!state.connectionState.explicit) {
    const host = requireMcpRuntimeContextHost(state, callContext);
    if (state.connectionState.observe(host.runtimeContext) === "refresh_required") {
      throw mcpErrors.context_refresh_required(
        readErrorWord("common.error.conflict"),
        {
          next_action: "context_resolve_then_retry",
          requires_bind: false,
          requires_user_confirmation: false,
          retry_same_idempotency_key: true,
          retry_when_context_status: "bound",
        },
        { key: "common.error.conflict" },
      );
    }
  }
  if (!state.runtimeConnection) {
    throw mcpErrors.connection_incomplete(
      readErrorWord("common.error.connection-required"),
      undefined,
      { key: "common.error.connection-required" },
    );
  }
}

export function requireMcpRuntimeContextHost(
  state: Pick<McpAuthorityState, "runtimeContextHost">,
  callContext: MolisWorkMcpToolCallContext = EMPTY_TOOL_CALL_CONTEXT,
): MolisWorkRuntimeContextHost {
  if (!state.runtimeContextHost) {
    throw mcpErrors.context_host_missing(
      readErrorWord("common.error.invalid"),
      undefined,
      { key: "common.error.invalid" },
    );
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

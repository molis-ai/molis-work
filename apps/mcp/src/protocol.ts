import { ACTION_ERROR_TEXT_KEYS, ActionError, isPlatformTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorBody, actionErrorKind, responseWords } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Keep host-specific Error classes outside the presentation and dispatch adapters. */
export type McpPresentationErrorFactory = (code: string, message: string, details?: Record<string, unknown>) => Error;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export interface McpToolList {
  readonly tools: readonly McpToolDefinition[];
  readonly _meta?: Record<string, unknown>;
}

export interface McpToolResult {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
  /** What the host says of this result besides its content (for a call that left a row in the call log, the number of its operation). */
  readonly _meta?: Record<string, unknown>;
}

export interface McpToolCallContext {
  /** Host per-call identity; never derived from model-supplied tool arguments. */
  readonly runtimeSessionId: string | null;
  readonly runtimeSessionIdSource: "threadId" | "sessionId" | "molis-work/sessionId" | null;
}

export interface McpProtocolPorts {
  readonly serverInfo: { readonly name: string; readonly version: string };
  readonly tools: readonly McpToolDefinition[] | Promise<readonly McpToolDefinition[]>;
  callTool(name: string, arguments_: Record<string, unknown>, context: McpToolCallContext): Promise<string | McpToolResult>;
  formatToolError(error: unknown): string;
}

/**
 * What this package reads for a failure when its embedder supplies no words of its own. Without the Host's provider directory only platform
 * words can be attributed to their owner. Neither the developer's message nor a bare key is ever shown (decision 97): without a language
 * this process has no sentence to say, and `code` stays in the body for developers.
 */
export function mcpRefusalWords(error: unknown): string {
  // A refusal forwarded from the Host already carries the words its exit chose, with the refusing owner's dictionary this process lacks.
  const given = responseWords(error);
  if (given) return given;
  if (error instanceof ActionError && error.text_key && isPlatformTextKey(error.text_key)) {
    const words = tryUiText(error.text_key, error.text_args);
    if (words) return words;
  }
  return tryUiText(ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)]) ?? UI_TEXT_UNAVAILABLE;
}

/**
 * One wire error for ordinary actions, context tools and management tools. The Host supplies a recorded diagnostic id and the words the
 * client reads in place of the developer's message (decision 97: the message is for debugging, `code` and `text_key` stay).
 */
export function formatMcpToolError(error: unknown, callId?: string, words?: string | null): string {
  const { details: original, ...body } = actionErrorBody(error);
  const details = { ...original };
  delete details.code;
  delete details.call_id;
  return JSON.stringify({ ...body, ...(words ? { error: words } : {}), ...(Object.keys(details).length ? { details } : {}), ...(callId ? { call_id: callId } : {}) });
}

function toolCallContextFromParams(params: Record<string, unknown>): McpToolCallContext {
  const empty = { runtimeSessionId: null, runtimeSessionIdSource: null };
  const meta = params._meta;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return empty;
  const metadata = meta as Record<string, unknown>;
  for (const key of ["molis-work/sessionId", "threadId", "sessionId"] as const) {
    const value = metadata[key];
    if (typeof value !== "string") continue;
    const runtimeSessionId = value.trim();
    if (runtimeSessionId) return { runtimeSessionId, runtimeSessionIdSource: key };
  }
  return empty;
}

/** Wire protocol only. The caller provides audience-filtered tools and the authorized application. */
export async function handleMcpMessage(
  message: Record<string, unknown>, ports: McpProtocolPorts | (Omit<McpProtocolPorts, "tools"> & {
    listTools(context: McpToolCallContext): Promise<McpToolList>;
  }),
): Promise<Record<string, unknown> | null> {
  const method = message.method as string;
  const msgId = message.id;
  if (method === "initialize") {
    const params = message.params;
    if (!params || typeof params !== "object" || Array.isArray(params)
      || typeof (params as Record<string, unknown>).protocolVersion !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test((params as Record<string, unknown>).protocolVersion as string)) {
      return { jsonrpc: "2.0", id: msgId, error: { code: -32602, message: "Unsupported or missing protocol version", data: { supported: ["2025-03-26"] } } };
    }
    // MCP lifecycle: negotiate back to our supported version rather than echoing an unknown client version.
    return {
      jsonrpc: "2.0", id: msgId,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: { listChanged: true }, resources: { subscribe: false, listChanged: false } },
        serverInfo: ports.serverInfo,
      },
    };
  }
  if (method === "notifications/initialized") return null;
  if (method === "ping") return { jsonrpc: "2.0", id: msgId, result: {} };
  if (method === "tools/list") {
    try {
      const result = "listTools" in ports
        ? await ports.listTools(toolCallContextFromParams((message.params ?? {}) as Record<string, unknown>))
        : { tools: await ports.tools };
      return { jsonrpc: "2.0", id: msgId, result };
    } catch (error) {
      return { jsonrpc: "2.0", id: msgId, error: { code: -32603, message: ports.formatToolError(error) } };
    }
  }
  if (method === "tools/call") {
    const params = message.params as { name: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> };
    if (!params || typeof params !== "object" || Array.isArray(params) || typeof params.name !== "string" || !params.name
      || (params.arguments !== undefined && (!params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments)))) {
      return { jsonrpc: "2.0", id: msgId, error: { code: -32602, message: "Tool call parameters must be a named object" } };
    }
    try {
      const output = await ports.callTool(params.name, params.arguments ?? {}, toolCallContextFromParams(params));
      const result = typeof output === "string" ? { content: [{ type: "text", text: output }], isError: false } : output;
      return { jsonrpc: "2.0", id: msgId, result };
    } catch (error) {
      return { jsonrpc: "2.0", id: msgId, result: { content: [{ type: "text", text: ports.formatToolError(error) }], isError: true } };
    }
  }
  if (method === "resources/list") return { jsonrpc: "2.0", id: msgId, result: { resources: [] } };
  if (method === "resources/templates/list") return { jsonrpc: "2.0", id: msgId, result: { resourceTemplates: [] } };
  return { jsonrpc: "2.0", id: msgId, error: { code: -32601, message: `Method not found: ${method}` } };
}

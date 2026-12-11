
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
  message: Record<string, unknown>, ports: Omit<McpProtocolPorts, "tools"> & {
    tools: McpProtocolPorts["tools"] | ((context: McpToolCallContext) => Promise<McpToolList>);
  },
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
        capabilities: { tools: {}, resources: { subscribe: false, listChanged: false } },
        serverInfo: ports.serverInfo,
      },
    };
  }
  if (method === "notifications/initialized") return null;
  if (method === "ping") return { jsonrpc: "2.0", id: msgId, result: {} };
  if (method === "tools/list") {
    try {
      const result = typeof ports.tools === "function"
        ? await ports.tools(toolCallContextFromParams((message.params ?? {}) as Record<string, unknown>))
        : { tools: await ports.tools };
      return { jsonrpc: "2.0", id: msgId, result };
    } catch (error) {
      return { jsonrpc: "2.0", id: msgId, error: { code: -32603, message: typeof ports.tools === "function" ? ports.formatToolError(error) : "Tool discovery failed" } };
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

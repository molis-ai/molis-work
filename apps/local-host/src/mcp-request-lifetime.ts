import { AsyncLocalStorage } from "node:async_hooks";
import { handleMcpMessage, MCP_SERVER_INFO, type McpToolList, type McpToolCallContext, type McpToolResult } from "@molis-ai/molis-work-app-mcp";
import { newCallId, recordedCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { responseWords } from "@molis-ai/molis-work-plugin-sdk";
import { formatMcpToolError, withCallIdMeta } from "./mcp-call-id.js";
import { localizeWebErrorMessage, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import type { EnsureMcpResidentHost } from "./mcp-resident-start.js";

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

export function mcpResidentManagement(ensure: EnsureMcpResidentHost | undefined, home: string, origin: string, signal: AbortSignal, controlToken?:string) {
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
    const reply = await handleMcpMessage(message, { serverInfo: MCP_SERVER_INFO, listTools: ports.tools,
      callTool: async (name, input, context) => withCallIdMeta(await ports.callTool(name, input, context)),
      formatToolError: error => formatMcpToolError(error, recordedCallId(), ports.words(error)),
    });
    if (message.method === "tools/list") signal?.throwIfAborted();
    return reply;
  }));
}

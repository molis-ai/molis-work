import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { safeParse, type AnySchema, type SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError, isJSONRPCErrorResponse, isJSONRPCResultResponse, type JSONRPCMessage, type RequestId } from "@modelcontextprotocol/sdk/types.js";

type Pending = { answer(message: JSONRPCMessage): void; reject(error: Error): void };

/**
 * The SDK always arms a cancellation timer in Protocol.request. For the connector's ordinary request/reply exchanges,
 * use its public transport directly and validate the reply with the schema supplied by Client. Client still negotiates
 * the protocol, handles inbound requests/notifications and validates tool outputs. A caller cancellation ends the request.
 */
export class ConnectorMcpClient extends Client {
  readonly #pending = new Map<RequestId, Pending>();

  override connect(transport: Transport, options?: RequestOptions): Promise<void> {
    const bridge: Transport = {
      start: () => transport.start(), send: (message, extra) => transport.send(message, extra), close: () => transport.close(),
      get sessionId() { return transport.sessionId; },
      setProtocolVersion: version => transport.setProtocolVersion?.(version),
    };
    const received = transport.onmessage, closed = transport.onclose, failed = transport.onerror;
    transport.onmessage = (message, extra) => {
      // The dispatch witness on the real transport must see the reply before the operation resumes.
      received?.(message, extra);
      const pending = (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) && message.id !== undefined && this.#pending.get(message.id);
      if (pending) pending.answer(message);
      else bridge.onmessage?.(message, extra);
    };
    transport.onclose = () => {
      closed?.();
      for (const pending of this.#pending.values()) pending.reject(McpError.fromError(ErrorCode.ConnectionClosed, "Connection closed"));
      bridge.onclose?.();
    };
    transport.onerror = error => { failed?.(error); bridge.onerror?.(error); };
    return super.connect(bridge, options);
  }

  override async request<T extends AnySchema>(request: Parameters<Client["request"]>[0], schema: T, options?: RequestOptions): Promise<SchemaOutput<T>> {
    // Explicit SDK request options (tasks, progress, a caller timeout, etc.) belong to its own protocol machinery.
    if (Object.keys(options ?? {}).some(key => key !== "signal")) return super.request(request, schema, options);
    const transport = this.transport, signal = options?.signal;
    if (!transport) return Promise.reject(McpError.fromError(ErrorCode.ConnectionClosed, "Connection closed"));
    signal?.throwIfAborted();
    const id = randomUUID();
    return new Promise<SchemaOutput<T>>((resolve, reject) => {
      const clear = () => { this.#pending.delete(id); signal?.removeEventListener("abort", cancel); };
      const cancel = () => {
        clear();
        reject(signal?.reason);
        void this.notification({ method: "notifications/cancelled", params: { requestId: id } }).catch(() => {});
      };
      this.#pending.set(id, {
        answer: message => {
          clear();
          if (isJSONRPCErrorResponse(message)) {
            reject(McpError.fromError(message.error.code, message.error.message, message.error.data));
          } else if (isJSONRPCResultResponse(message)) {
            try {
              const result = safeParse(schema, message.result);
              if (result.success) resolve(result.data);
              else reject(result.error);
            } catch (error) { reject(error); }
          }
        },
        reject: error => { clear(); reject(error); },
      });
      signal?.addEventListener("abort", cancel, { once: true });
      // R8: MCP's JSON-RPC wire version.
      try { void transport.send({ ...request, jsonrpc: "2.0", id }).catch(error => { clear(); reject(error); }); }
      catch (error) { clear(); reject(error); }
    });
  }
}

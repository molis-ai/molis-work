import { mcpErrors } from "./mcp-errors.js";
import type { MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { McpToolCallContext } from "@molis-ai/molis-work-app-mcp";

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
 * (`runtime:<runtime_id>`) and, when the host declares a stable Session for the call, that Session after it. These tools
 * also work from a workspace alone, before any Session is known, so the Session is not required; the arguments never name
 * an actor. The resident context handler receives independent Runtime/protocol metadata from the Home-token holder and
 * uses this same factory to construct the client, Session and actor.
 */
export function runtimeConnectionIdentity(
  host: MolisWorkRuntimeContextHost | null,
  callContext: McpToolCallContext,
): { client_id: string; runtime_session_id: string | null; actor_id: string } {
  const runtimeId = host?.runtimeContext.runtime_id?.trim();
  if (!host || !runtimeId) {
    throw mcpErrors.runtime_identity_missing(
      "The MCP host has no trusted Runtime identity. Reconnect the Molis Work MCP so the host provides runtime_id; do not put an identity in tool arguments.",
    );
  }
  const clientId = `runtime:${runtimeId}`;
  const sessionId = stableRuntimeSessionId(host, callContext);
  return { client_id: clientId, runtime_session_id: sessionId, actor_id: runtimeActorId(clientId, sessionId) };
}

function stableRuntimeSessionId(
  host: MolisWorkRuntimeContextHost,
  callContext: McpToolCallContext,
): string | null {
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

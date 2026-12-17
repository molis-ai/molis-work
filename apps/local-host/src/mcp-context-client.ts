import type { McpToolCallContext } from "@molis-ai/molis-work-app-mcp";
import type { MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorFromResponse } from "@molis-ai/molis-work-plugin-sdk";
import { currentCallId, markCallRecorded, newCallId } from "@molis-ai/molis-work-kernel";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import { closedRecord, runtimeHostMetadata, type ContextCacheUpdate } from "./mcp-context-envelope.js";
import { modelUncertainDelivery, postToResidentHost, residentHostOrigin } from "./resident-host-request.js";

/** One explicitly pinned request. An unavailable or ambiguous resident never causes a local catalog fallback. */
export async function forwardMcpContext(options: {
  url: string; controlToken?:string; host: MolisWorkRuntimeContextHost; context: McpToolCallContext; signal: AbortSignal;
  operation: "tool" | "restore" | "alias"; tool?: { name: string; arguments: Record<string, unknown> };
  checkCurrent(): void; updateCache(update: ContextCacheUpdate): void;
}): Promise<string | null> {
  const home = options.host.homeDirectory;
  if (!home) throw new ActionError("actions.home_required", "Missing Home for context forwarding", { text_key: "common.error.invalid" });
  const origin = residentHostOrigin(options.url), homeId = actionGatewayHomeId(home);
  const metadata = runtimeHostMetadata(options.host), protocol = structuredClone(options.context);
  const tool = options.tool ? structuredClone(options.tool) : undefined;
  const callId = currentCallId() ?? newCallId();
  const request = async (body: Record<string, unknown>) => {
    options.checkCurrent(); options.signal.throwIfAborted();
    const answer = await postToResidentHost({ origin, homeDirectory: home, controlToken:options.controlToken, homeId, path: ACTION_GATEWAY_PATH,
      signal: options.signal, uncertain: modelUncertainDelivery("Resolve the current connection again and check the original request's result; it is not resent automatically."),
      body: { ...body, home_id: homeId } });
    options.checkCurrent(); options.signal.throwIfAborted();
    if (!answer) throw new ActionError("actions.service_unavailable", "Resident service not connected", { text_key: "common.error.unavailable" });
    return answer;
  };
  const description = await request({ operation: "context.describe" });
  if (!description.ok) throw actionErrorFromResponse(description.status, description.body);
  const instance = description.body.instance_id;
  if (typeof instance !== "string" || !instance) throw new ActionError("actions.transport_invalid", "Invalid response from the resident context service", { text_key: "common.error.invalid" });
  const answer = await request({ operation: `context.${options.operation}`, instance_id: instance, metadata, protocol,
    call_id: callId, ...(tool ? { tool } : {}) });
  if (answer.body.instance_id !== instance) {
    if (!answer.ok && answer.body.instance_id === undefined) throw actionErrorFromResponse(answer.status, answer.body);
    throw new ActionError("actions.host_replaced", "Resident service replaced", { text_key: "workbench.mcp-access.error.rediscover" });
  }
  if (answer.body.call_id === callId && currentCallId() === callId) markCallRecorded();
  if (answer.body.cache !== undefined) options.updateCache(readCache(answer.body.cache));
  if (!answer.ok) throw actionErrorFromResponse(answer.status, answer.body);
  const result = answer.body.result;
  if (!(typeof result === "string" || result === null)) throw new ActionError("actions.transport_invalid", "Invalid resident context result", { text_key: "common.error.invalid" });
  return result;
}

function readCache(value: unknown): ContextCacheUpdate {
  const cache = closedRecord(value, ["kind", "connection", "clearRefresh"]);
  if (cache.kind === "none") return { kind: "none" };
  if (cache.kind === "clear" && typeof cache.clearRefresh === "boolean") return { kind: "clear", clearRefresh: cache.clearRefresh };
  if (cache.kind === "accept") {
    if (cache.connection === null) return { kind: "accept", connection: null };
    const connection = closedRecord(cache.connection, ["projectId", "databasePath", "webBaseUrl"]);
    if (typeof connection.projectId === "string" && typeof connection.databasePath === "string" && typeof connection.webBaseUrl === "string") {
      return { kind: "accept", connection: { projectId: connection.projectId, databasePath: connection.databasePath, webBaseUrl: connection.webBaseUrl } };
    }
  }
  throw new ActionError("actions.transport_invalid", "Invalid resident context connection state", { text_key: "common.error.invalid" });
}

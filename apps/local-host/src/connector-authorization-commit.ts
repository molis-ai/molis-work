import { normalizeConnectorTokenInput } from "./connectors/index.js";
import { activateConnectorConnection, assertMcpActivationSource, type ConnectorActivation } from "./connector-activation.js";
import type { McpSourceCheck } from "./connector-mcp-configuration.js";
import { assertConnectorAuthorizationPending, finishConnectorAuthorization } from "./connector-authorization-status.js";

/** Every protocol finishes here and activates immediately once verified (action-as-grant, Decision 70 / SLIM-04). */
export function submitConnectorActivation(home: string, state: string, completion: ConnectorActivation, mcpCheck?: McpSourceCheck) {
  if (completion.kind === "token") completion = { ...completion, input: normalizeConnectorTokenInput(completion.input) };
  assertConnectorAuthorizationPending(home, state);
  assertMcpActivationSource(completion, mcpCheck);
  const connection = activateConnectorConnection(home, completion, mcpCheck);
  finishConnectorAuthorization(home, state, "connected", connection.connection_id);
  return { status: "connected" as const, connection };
}

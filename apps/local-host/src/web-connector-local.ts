import type { IncomingMessage, ServerResponse } from "node:http";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { readLocalWebBody, sendLocalWebRefusal, sendLocalWebJson } from "./web-http.js";
import { submitLocalMcpSetup } from "./connectors/cli.js";
import type { ConnectorMcpDirectory } from "./connectors/outbound-mcp.js";

/** Values go straight from the authenticated local page to the secret owner, never through an action ledger. */
export async function handleConnectorLocalHttp(request: IncomingMessage, response: ServerResponse, url: URL, home: string, remember: ConnectorMcpDirectory["remember"], beforeEffect: () => void) {
  if (url.pathname !== "/api/settings/connectors/methods/local/connect") return false;
  try {
    if (request.method !== "POST") { sendLocalWebJson(response, 405, { error: "Method not allowed" }); return true; }
    const body = await readLocalWebBody(request);
    if (typeof body.setup_id !== "string" || !body.environment || typeof body.environment !== "object" || Array.isArray(body.environment) || Object.keys(body).some(key => !["setup_id", "environment"].includes(key))) throw connectorErrors["connector.mcp.configuration"]("Invalid local setup submission", { key: "workbench.connectors.error.submit-local" });
    sendLocalWebJson(response, 200, await submitLocalMcpSetup(home, body.setup_id, body.environment as Record<string, string>, remember, { beforeEffect }));
  } catch (error) { sendLocalWebRefusal(response, error); }
  return true;
}

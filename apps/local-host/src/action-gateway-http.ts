import type { IncomingMessage, ServerResponse } from "node:http";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ActionError, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { withCallId } from "@molis-ai/molis-work-kernel";
import { ACTION_GATEWAY_OPERATION_HEADER, ACTION_GATEWAY_OPERATIONS, ACTION_GATEWAY_PATH, actionGatewayHomeId, type ActionGatewayOperation } from "./action-gateway.js";
import { recordedCallIdField } from "./native-plugin-http.js";
import { authorizeMcpAction, authorizeMcpActions, refuseUnlistedMcpTool } from "./mcp-action-client.js";
import { actionClientAudience } from "./mcp-action-client.js";
import { projectWorkspaceContext, workspaceContextReader } from "./mcp-authority.js";
import { authenticateMcpClientProof } from "./mcp-client-credentials.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { readLocalWebBody, requestAbortSignal, sendLocalGatewayJson as sendJson, sendMethodNotAllowed, writeLocalJson } from "./web-http.js";
import { gatewayActionErrorResponse, runBackgroundWork, type GatewayActionErrorOptions } from "@molis-ai/molis-work-host-base";
import { lastUsedLocale } from "./product-home.js";
import { serveHomeSnapshot } from "./home-backup.js";
import { serveManagementAction } from "./management-action-client.js";
import { servePluginInstall } from "./plugin-install-actions.js";
import { serveRuntimeContext } from "./mcp-context-gateway.js";
import type { ProjectDeletionPorts } from "./project-deletion-service.js";

/** What the one gateway serves besides the action directory, each still behind its own checks; the Host side of each lives in its file. */
export interface ActionGatewayOwner {
  readonly home: string;
  readonly host: HostPersonEntry;
  readonly withCatalog: LocalWebCatalogRunner;
  readonly credentialHome: string;
  readonly deletion: ProjectDeletionPorts;
  readonly accountCurrent?: () => void;
}

/**
 * The resident Host's one loopback gateway (`/api/internal/action-service`). Every process that forwards to this Home's Host — the
 * stdio MCP, the management MCP, the command line, the Runtime's launcher — posts here and names an `operation` in a header and in
 * the body; there is no second internal address. The header picks the operation's checks and size limit before any of the body is read.
 * Must be mounted after the existing local origin, control-token and one-time-key gate (C-01); each operation then keeps the
 * checks it had (client proof for the directory and the connection tools, control token only for maintenance, the platform review operations only for management).
 */
export async function handleActionGatewayHttp(request: IncomingMessage, response: ServerResponse, url: URL, owner: ActionGatewayOwner): Promise<boolean> {
  if (url.pathname !== ACTION_GATEWAY_PATH) return false;
  if (request.method !== "POST") { sendMethodNotAllowed(response, ["POST"]); return true; }
  const fail = (error: unknown) => {
    // Its words are already chosen with the refusing plugin's own reader: written as they are, not read again without it.
    const failure = gatewayActionErrorResponse(error, lastUsedLocale(owner.home));
    if (!response.destroyed) writeLocalJson(response, failure.status, failure.body);
  };
  const operation = actionGatewayOperation(request);
  // Attaching to the current account is the installation's, answered before any Home's Host (`space-web-server.ts`).
  if (!operation || operation === "account.connect") { fail(new ActionError("actions.input_invalid", "Unsupported internal gateway operation", { text_key: "common.error.invalid" })); return true; }
  // The maintenance checks its callers before it reads anything (S-07).
  if (operation === "home.snapshot") { await serveHomeSnapshot(request, response, () => readActionGatewayBody(request, operation), owner.home, owner.host); return true; }
  let body: Record<string, unknown>;
  try { body = await readActionGatewayBody(request, operation); }
  catch (error) { fail(error); return true; }
  switch (operation) {
    case "management.invoke": await serveManagementAction(request, response, body, owner.home, owner.host, owner.accountCurrent); break;
    case "plugin.install": await servePluginInstall(request, response, body, owner.home, owner.host, owner.withCatalog, owner.accountCurrent); break;
    case "context.describe": case "context.tool": case "context.restore": case "context.alias": await serveRuntimeContext(request, response, body, owner); break;
    case "discover": case "discoverOne": case "invoke": await serveActions(request, response, body, owner); break;
  }
  return true;
}

async function serveActions(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>, owner: ActionGatewayOwner): Promise<void> {
  const { home, host, withCatalog, credentialHome } = owner;
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Gateway caller disconnected", { text_key: "common.error.cancelled" }));
  const abortSignal = disconnected.signal;
  const fail = (error: unknown, options?: GatewayActionErrorOptions) => {
    const failure = gatewayActionErrorResponse(error, lastUsedLocale(home), options);
    if (!response.destroyed) writeLocalJson(response, failure.status, failure.body);
  };
  try {
    if (typeof body.home_id !== "string") throw new ActionError("actions.input_invalid", "Missing gateway Home id", { text_key: "common.error.invalid" });
    if (body.home_id !== actionGatewayHomeId(home)) throw new ActionError("actions.home_mismatch", "Gateway Home mismatch", { text_key: "common.error.forbidden" });
    const identity = authenticateMcpClientProof(credentialHome, home, host.instanceId, request.headers["x-molis-work-client-proof"], body.operation === "invoke");
    const clientId = identity.clientId;
    const fields = ["operation", "home_id", "project_id", "instance_id", "capability", "input", "runtime_session_id", "call_id", "unlisted_tool"];
    if (Object.keys(body).some(key => !fields.includes(key)) || typeof body.operation !== "string" || !["discover", "discoverOne", "invoke"].includes(body.operation)
      || !(body.project_id === null || typeof body.project_id === "string" && body.project_id.length > 0 && body.project_id === body.project_id.trim())
      || (body.instance_id !== undefined && typeof body.instance_id !== "string")
      || (body.unlisted_tool !== undefined && (body.operation !== "invoke" || typeof body.unlisted_tool !== "string" || body.input !== undefined))
      || (body.operation !== "invoke" && body.input !== undefined)
      || (body.operation === "discover" && body.capability !== undefined)) throw new ActionError("actions.input_invalid", "Invalid gateway operation or capability", { text_key: "common.error.invalid" });
    if (body.runtime_session_id !== undefined && (typeof body.runtime_session_id !== "string" || !body.runtime_session_id.trim()
      || !clientId.startsWith("runtime:"))) throw new ActionError("actions.input_invalid", "Invalid runtime session metadata", { text_key: "common.error.invalid" });
    // Client grants belong to the authenticated client. A personal-space conversation grant also checks its reported session.
    // The Host owns `agent:` identities; a forwarding process may never borrow their grants.
    if (actionClientAudience(clientId) === "agent") throw new ActionError("actions.input_invalid", "Internal agent identity cannot use the gateway", { text_key: "common.error.invalid" });
    // The number of the operation an invocation belongs to is the forwarding process's own and takes this one shape; a discovery has none.
    if (body.operation === "invoke" ? !isUuid(body.call_id) : body.call_id !== undefined) throw new ActionError("actions.input_invalid", "Invalid gateway call id", { text_key: "common.error.invalid" });
    const serve = async () => {
      let invokedErrorOptions: GatewayActionErrorOptions | undefined;
      try {
        const instance = host.instanceId;
        if (body.operation === "invoke" ? body.instance_id !== instance : body.instance_id !== undefined && body.instance_id !== instance) {
          throw new ActionError("actions.host_replaced", "Host replaced before discovery completed", { text_key: "common.error.conflict" });
        }
        const projectId = body.project_id as string | null;
        const project = projectId ? await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId)) : null;
        const reference = project ? molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path }) : undefined;
        const checkTransport = () => {
          abortSignal.throwIfAborted();
          identity.assertCurrent();
          if (host.instanceId !== instance || host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Original Host closed", { text_key: "common.error.unavailable" });
        };
        checkTransport();
        const locale = lastUsedLocale(home);
        const context_reader = project ? workspaceContextReader(() => projectWorkspaceContext(withCatalog, home, project.project_id)) : undefined;
        const caller: ActionCallContext = { actor_id: clientId, project_id: project?.project_id ?? null, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId }, permissions: [], signal: abortSignal, locale,
          ...(context_reader ? { context_reader } : {}),
          ...(body.operation === "invoke" ? { call_id: body.call_id as string } : {}),
          ...(body.runtime_session_id === undefined ? {} : { audit_actor_id: `${clientId}:${body.runtime_session_id}`, runtime_session_id: body.runtime_session_id as string }) };
        await runBackgroundWork(locale, async () => {
          if (body.operation === "discoverOne") {
            const capability = parseGatewayCapability(body.capability);
            const { context, service } = await authorizeMcpAction(host, caller, capability, reference, checkTransport, checkTransport);
            sendJson(response, 200, { instance_id: instance, action: await service.discoverOne(context, capability) ?? null });
            return;
          }
          if (typeof body.unlisted_tool === "string") {
            const pinned = body.capability === undefined ? undefined : parseGatewayCapability(body.capability);
            const target = pinned ? host.inspectOneActionMetadata(caller, pinned, reference) : undefined;
            invokedErrorOptions = target && target.provider.kind !== "system" ? { pluginTextPrefix: target.provider.text_prefix ?? null } : undefined;
            await refuseUnlistedMcpTool(host, caller, reference, body.unlisted_tool, pinned, checkTransport);
            invokedErrorOptions = undefined;
            sendJson(response, 200, { instance_id: instance });
            return;
          }
          const capability = body.operation === "invoke" ? parseGatewayCapability(body.capability) : undefined;
          const { context, service } = await authorizeMcpActions(host, caller, reference, checkTransport, checkTransport, () => {
            if (host.instanceId !== instance || host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Original Host closed", { text_key: "common.error.unavailable" });
          });
          if (body.operation === "discover") { sendJson(response, 200, { instance_id: instance, actions: await service.discover(context) }); return; }
          const target = host.inspectOneActionMetadata(context, capability!, reference);
          invokedErrorOptions = target && target.provider.kind !== "system" ? { pluginTextPrefix: target.provider.text_prefix ?? null } : undefined;
          const result = await service.invoke(context, capability!, body.input);
          invokedErrorOptions = undefined;
          // The forwarding process reads no response header (`postToResidentHost`): the number joins the body when a row was written for it.
          sendJson(response, 200, { instance_id: instance, result, ...recordedCallIdField() });
        });
      } catch (error) { fail(error, invokedErrorOptions); }
    };
    // An invocation runs under the number its process made, so the rows it writes and the answer (success or failure) name that number.
    await (body.operation === "invoke" ? withCallId(body.call_id as string, serve) : serve());
  } catch (error) { fail(error); }
  finally { disconnected.dispose(); }
}

function parseGatewayCapability(value: unknown): ActionReference {
  const capability = value as ActionReference | undefined;
  if (!capability || typeof capability !== "object" || Array.isArray(capability)
    || Object.keys(capability).some(key => !["capability_id", "provider_id"].includes(key))
    || typeof capability.capability_id !== "string" || !capability.capability_id.trim()
    || (capability.provider_id !== undefined && (typeof capability.provider_id !== "string" || !capability.provider_id.trim()))) {
    throw new ActionError("actions.input_invalid", "Invalid capability reference", { text_key: "common.error.invalid" });
  }
  return capability;
}

/**
 * Every operation's largest body, each the size it had as its own address: a plugin package carries its code as base64, so it is
 * larger than the 8 MiB of code it may hold. Attaching to the account reads no body.
 */
const OPERATION_BYTES: Readonly<Record<Exclude<ActionGatewayOperation, "account.connect">, number>> = {
  discover: 16 * 1024 * 1024, discoverOne: 16 * 1024 * 1024, invoke: 16 * 1024 * 1024, "management.invoke": 16 * 1024 * 1024,
  "plugin.install": SKILL_LIMITS.packageBytes,
  "home.snapshot": 64 * 1024, "context.describe": 64 * 1024, "context.tool": 64 * 1024, "context.restore": 64 * 1024, "context.alias": 64 * 1024,
};

/** The operation a gateway request names in its header, known before any of the body is read; null when it names none the gateway has. */
export function actionGatewayOperation(request: IncomingMessage): ActionGatewayOperation | null {
  const value = request.headers[ACTION_GATEWAY_OPERATION_HEADER];
  return typeof value === "string" && (ACTION_GATEWAY_OPERATIONS as readonly string[]).includes(value) ? value as ActionGatewayOperation : null;
}

/**
 * The body of a request for one operation: read as it arrives and refused as too large the moment it passes that operation's size,
 * then a JSON object that names the same operation. A body written for another operation is refused, whatever the header says.
 */
export async function readActionGatewayBody(request: IncomingMessage, operation: Exclude<ActionGatewayOperation, "account.connect">): Promise<Record<string, unknown>> {
  const body = await readLocalWebBody(request, OPERATION_BYTES[operation]);
  if (body.operation !== operation) throw new ActionError("actions.input_invalid", "Internal operation mismatch", { text_key: "common.error.invalid" });
  return body;
}

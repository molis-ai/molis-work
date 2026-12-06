import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { withCallId } from "@molis-ai/molis-work-kernel";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId, isGatewayCallId, type ActionGatewayOperation } from "./action-gateway.js";
import { recordedCallIdField } from "./call-id-response.js";
import { authorizeMcpAction, authorizeMcpActions } from "./mcp-action-client.js";
import { actionClientAudience } from "./mcp-action-grants.js";
import { authenticateMcpClientProof } from "./mcp-client-credentials.js";
import { molisWorkHostProjectReference, type MolisWorkLocalHost } from "./project-host.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { requestAbortSignal, sendLocalGatewayJson as sendJson } from "./web-http.js";
import { gatewayActionErrorResponse } from "./ui-error-words.js";
import { lastUsedLocale } from "./ui-locale-memory.js";
import { runBackgroundWork } from "./web-locale.js";
import { serveHomeSnapshot } from "./home-maintenance-gateway.js";
import { serveManagementAction } from "./management-action-gateway.js";
import { servePluginInstall } from "./plugin-install-gateway.js";
import { serveRuntimeContext } from "./mcp-context-gateway.js";
import type { ProjectDeletionPorts } from "./project-deletion-service.js";

/** What the one gateway serves besides the action directory, each still behind its own checks; the Host side of each lives in its file. */
export interface ActionGatewayOwner {
  readonly home: string;
  readonly host: MolisWorkLocalHost;
  readonly withCatalog: LocalWebCatalogRunner;
  readonly credentialHome: string;
  readonly deletion: ProjectDeletionPorts;
  readonly accountCurrent?: () => void;
}

/**
 * The resident Host's one loopback gateway (`/api/internal/action-service`). Every process that forwards to this Home's Host — the
 * stdio MCP, the management MCP, the command line, the Runtime's launcher — posts here with an `operation`; there is no second internal
 * address. Must be mounted after the existing local origin, control-token and one-time-key gate (C-01); each operation then keeps the
 * checks it had (client proof for the directory, control token only for maintenance, the platform review operations only for management).
 */
export async function handleActionGatewayHttp(request: IncomingMessage, response: ServerResponse, url: URL, owner: ActionGatewayOwner): Promise<boolean> {
  if (url.pathname !== ACTION_GATEWAY_PATH) return false;
  if (request.method !== "POST") { sendJson(response, 405, { error: "只支持本机 POST 调用" }); return true; }
  let body: Record<string, unknown>;
  try { body = await readActionGatewayBody(request); }
  catch (error) {
    const failure = gatewayActionErrorResponse(error, lastUsedLocale(owner.home));
    if (!response.destroyed) sendJson(response, failure.status, failure.body);
    return true;
  }
  switch (body.operation as ActionGatewayOperation) {
    case "home.snapshot": await serveHomeSnapshot(request, response, body, owner.home, owner.host); break;
    case "management.invoke": await serveManagementAction(request, response, body, owner.home, owner.host, owner.accountCurrent); break;
    case "plugin.install": await servePluginInstall(request, response, body, owner.home, owner.host, owner.withCatalog, owner.accountCurrent); break;
    case "context.describe": case "context.tool": case "context.restore": case "context.alias": await serveRuntimeContext(request, response, body, owner); break;
    case "discover": case "discoverOne": case "invoke": await serveActions(request, response, body, owner); break;
    // Attaching to the current account is the installation's, answered before any Home's Host (`space-web-server.ts`).
    default: {
      const failure = gatewayActionErrorResponse(new ActionError("actions.input_invalid", "这个 Home 不接受这项内部操作"), lastUsedLocale(owner.home));
      sendJson(response, failure.status, failure.body);
    }
  }
  return true;
}

async function serveActions(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>, owner: ActionGatewayOwner): Promise<void> {
  const { home, host, withCatalog, credentialHome } = owner;
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "调用连接已断开"));
  const abortSignal = disconnected.signal;
  const fail = (error: unknown) => {
    const failure = gatewayActionErrorResponse(error, lastUsedLocale(home));
    if (!response.destroyed) sendJson(response, failure.status, failure.body);
  };
  try {
    if (typeof body.home_id !== "string") throw new ActionError("actions.input_invalid", "动作传输参数缺少 Home");
    if (body.home_id !== actionGatewayHomeId(home)) throw new ActionError("actions.home_mismatch", "连接的系统服务属于另一个 Home");
    const identity = authenticateMcpClientProof(credentialHome, home, host.instanceId, request.headers["x-molis-work-client-proof"], body.operation === "invoke");
    const clientId = identity.clientId;
    const fields = ["operation", "home_id", "project_id", "instance_id", "capability", "input", "runtime_session_id", "call_id"];
    if (Object.keys(body).some(key => !fields.includes(key)) || !["discover", "discoverOne", "invoke"].includes(String(body.operation))
      || !(body.project_id === null || typeof body.project_id === "string" && body.project_id.trim())
      || (body.instance_id !== undefined && typeof body.instance_id !== "string")
      || (body.operation !== "invoke" && body.input !== undefined)
      || (body.operation === "discover" && body.capability !== undefined)) throw new ActionError("actions.input_invalid", "动作传输参数无效");
    if (body.runtime_session_id !== undefined && (typeof body.runtime_session_id !== "string" || !body.runtime_session_id.trim()
      || !clientId.startsWith("runtime:"))) throw new ActionError("actions.input_invalid", "Runtime 会话元数据无效");
    // Grants are matched by client id alone, and `agent:` ids are the Host's own runtimes (the built-in Agent, later a task's grant
    // subject): a forwarding process naming one would borrow that client's grants. Nothing outside the Host may speak as them.
    if (actionClientAudience(clientId) === "agent") throw new ActionError("actions.input_invalid", "内部 Agent 的身份不能经网关使用");
    // The number of the operation an invocation belongs to is the forwarding process's own and takes this one shape; a discovery has none.
    if (body.operation === "invoke" ? !isGatewayCallId(body.call_id) : body.call_id !== undefined) throw new ActionError("actions.input_invalid", "调用编号无效");
    const serve = async () => {
      try {
        const instance = host.instanceId;
        if (body.operation === "invoke" ? body.instance_id !== instance : body.instance_id !== undefined && body.instance_id !== instance) {
          throw new ActionError("actions.host_replaced", "系统服务已重启，请重新发现能力");
        }
        const projectId = body.project_id as string | null;
        const project = projectId ? await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId)) : null;
        const reference = project ? molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path }) : undefined;
        const checkTransport = () => {
          abortSignal.throwIfAborted();
          identity.assertCurrent();
          if (host.instanceId !== instance || host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "原系统服务已关闭");
        };
        checkTransport();
        const locale = lastUsedLocale(home);
        const caller: ActionCallContext = { actor_id: clientId, project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId }, permissions: [], signal: abortSignal, locale,
          ...(body.operation === "invoke" ? { call_id: body.call_id as string } : {}),
          ...(body.runtime_session_id === undefined ? {} : { audit_actor_id: `${clientId}:${body.runtime_session_id}`, actor_kind: "runtime", runtime_session_id: body.runtime_session_id as string }) };
        await runBackgroundWork(locale, async () => {
          if (body.operation === "discoverOne") {
            const capability = parseGatewayCapability(body.capability);
            const { context, service } = await authorizeMcpAction(host, caller, capability, home, reference, checkTransport, checkTransport);
            sendJson(response, 200, { instance_id: instance, action: await service.discoverOne(context, capability) ?? null });
            return;
          }
          const capability = body.operation === "invoke" ? parseGatewayCapability(body.capability) : undefined;
          const { context, service } = await authorizeMcpActions(host, caller, home, reference, checkTransport, checkTransport, () => {
            if (host.instanceId !== instance || host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "原系统服务已关闭");
          });
          if (body.operation === "discover") { sendJson(response, 200, { instance_id: instance, actions: await service.discover(context) }); return; }
          const result = await service.invoke(context, capability!, body.input);
          // The forwarding process reads no response header (`postToResidentHost`): the number joins the body when a row was written for it.
          sendJson(response, 200, { instance_id: instance, result, ...recordedCallIdField() });
        });
      } catch (error) { fail(error); }
    };
    // An invocation runs under the number its process made, so the rows it writes and the answer (success or failure) name that number.
    await (body.operation === "invoke" ? withCallId(body.call_id as string, serve) : serve());
  } catch (error) { fail(error); }
  finally { disconnected.dispose(); }
}

function parseGatewayCapability(value: unknown): ActionReference {
  const capability = value as ActionReference | undefined;
  if (!capability || typeof capability !== "object" || Array.isArray(capability)
    || Object.keys(capability).some(key => !["capability_id", "version", "provider_id"].includes(key))
    || typeof capability.capability_id !== "string" || !capability.capability_id.trim()
    || !Number.isSafeInteger(capability.version) || capability.version < 1
    || (capability.provider_id !== undefined && (typeof capability.provider_id !== "string" || !capability.provider_id.trim()))) {
    throw new ActionError("actions.input_invalid", "能力引用无效");
  }
  return capability;
}

/** Every operation's largest body: a plugin package carries its code as base64, so it is larger than the 8 MiB of code it may hold. */
const OPERATION_BYTES: Readonly<Record<ActionGatewayOperation, number>> = {
  discover: 16 * 1024 * 1024, discoverOne: 16 * 1024 * 1024, invoke: 16 * 1024 * 1024, "management.invoke": 16 * 1024 * 1024,
  "plugin.install": 24 * 1024 * 1024,
  "home.snapshot": 64 * 1024, "context.describe": 64 * 1024, "context.tool": 64 * 1024, "context.restore": 64 * 1024, "context.alias": 64 * 1024,
  "account.connect": 64 * 1024,
};
const LARGEST_BODY = Math.max(...Object.values(OPERATION_BYTES)), SMALLEST_BODY = Math.min(...Object.values(OPERATION_BYTES));

/**
 * The gateway's request: a JSON object naming one known operation, within that operation's size. A body that names no known operation
 * is held to the smallest size, so nothing larger than any operation would take is answered as anything but too large.
 */
export function readActionGatewayBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let bytes = 0;
    request.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes <= LARGEST_BODY) chunks.push(chunk); });
    request.once("error", reject); request.once("aborted", () => reject(new ActionError("actions.cancelled", "调用已中断")));
    request.once("end", () => {
      try {
        const tooLarge = (limit: number) => { if (bytes > limit) throw new ActionError("actions.input_too_large", "请求内容过大", { kind: "too_large" }); };
        tooLarge(LARGEST_BODY);
        let body: unknown;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
        catch { tooLarge(SMALLEST_BODY); throw new ActionError("actions.input_invalid", "请求不是有效 JSON", { kind: "invalid" }); }
        const operation = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).operation : undefined;
        if (typeof operation !== "string" || !Object.hasOwn(OPERATION_BYTES, operation)) {
          tooLarge(SMALLEST_BODY);
          throw new ActionError("actions.input_invalid", "内部操作无效");
        }
        tooLarge(OPERATION_BYTES[operation as ActionGatewayOperation]);
        resolve(body as Record<string, unknown>);
      } catch (error) { reject(error); }
    });
  });
}

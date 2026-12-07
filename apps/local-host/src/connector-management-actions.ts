import { ActionError, defineErrorCodes, requireSynchronous, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginReachesPersonalSpace } from "./personal-space.js";
import { HOST_CONNECTIONS_OBSERVE_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { noProjectMcp, listProjectMcpConnections, manageProjectMcp, type ProjectMcpManagementPort } from "./connectors/outbound-mcp.js";
import { controlConnectorConnection } from "./connector-management-service.js";
import { listConnectorSettingsCards } from "./connector-directory.js";
import { listConnectorConnectionViews } from "./connector-connection-views.js";
import { cancelConnectorAuthorization, connectorAuthorizationStatus, requireConnectorInitiator } from "./connector-authorization-status.js";
import { checkConnectorConnection, verifyEnabledConnection } from "./connector-check-service.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import type { ConnectorMcpDirectory } from "./connectors/outbound-mcp.js";
import { describeConnectorStatus, type ConnectorActionInspector } from "./connector-status-view.js";
import type { ConnectorConnectionView, ConnectorConnectionStatus } from "@molis-ai/molis-work-contracts/services/connector-host";

export type ManagedConnectorView = (ConnectorConnectionView & { revision: string | undefined; status: ConnectorConnectionStatus })
  | Awaited<ReturnType<typeof listProjectMcpConnections>>[number];

const managementErrors = defineErrorCodes("connector.management", { authorization_unknown: "not_found" });

import { CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE } from "./local-provider-permissions.js";
export { CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE };
const serviceFilter = { type: "object", properties: { service_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" } } };
const authorizationInput = { type: "object", properties: { authorization_id: { type: "string", format: "uuid" } }, required: ["authorization_id"] };
const output = { type: "object" };
/** What every connection action shares; `availability` is offered to plugins and answers only for a connection bound to the caller. */
const offered = { scope: "home", audiences: ["user", "agent", "mcp"], subject_kinds: ["connector"] } as const;
/** The person's connections are Home-wide, not a space's (`space: "home"`): a project's plugin does not read or change them (batch 113 #2627). */
const metadata = { ...offered, space: "home" } as const;

/** Management exists before a connection or project exists. It never accepts or returns credentials. */
export const connectorManagementActions = {
  catalog: { capability_id: "connectors.methods.read", version: 1, operation: "query", action: { ...metadata,
    title: "查询服务接入方式", description: "传入 {} 读取全部服务的连接方式、本人前置条件和正式入口；仅在已知 connector_id 时用 service_id 过滤，不按显示名或自拟名称查询。in_app 是已有处理器，external 只是说明链接；账号验证不等于业务操作可用。",
    kind: "query", effect: "read", permissions: [CONNECTOR_MANAGEMENT_READ], input_schema: serviceFilter, output_schema: output } } as ActionDefinition,
  list: { capability_id: "connectors.connections.read", version: 1, operation: "query", action: { ...metadata,
    title: "查看服务连接", description: "列出本人已有服务连接和账号标签。记录中的 connected 表示保存的授权状态；是否此刻连通须调用检查连接，不能把保存配置当成调用成功。插件和模型的实际使用位置由 connectors.usages.read 读取。",
    kind: "query", effect: "read", permissions: [CONNECTOR_MANAGEMENT_READ], input_schema: serviceFilter, output_schema: output } } as ActionDefinition<{ service_id?: string }, { connections: ManagedConnectorView[] }>,
  // A command that runs a program (113 W1-d, P line): checking a CLI or local MCP connection starts it as a child process, the same act as
  // connectors.cli.connect, and writes the check record. A remote check is counted the same way rather than split by input.
  check: { capability_id: "connectors.connection.check", version: 1, operation: "command", action: { ...metadata,
    title: "检查服务连接", description: "检查所选连接的真实账号或 MCP 握手与能力；刷新能力库。只作连接与身份检查，不执行服务业务工具或业务写入。失败保留原任务和连接，不换账号。",
    kind: "operation", effect: "exec", scheduling: "concurrent", permissions: [CONNECTOR_MANAGEMENT_READ],
    input_schema: { type: "object", properties: { connection_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" } }, required: ["connection_id"] }, output_schema: output } } as ActionDefinition,
  control: { capability_id: "connectors.connection.control", version: 1, operation: "command", action: { ...metadata,
    title: "启用或停用连接", description: "按明确的连接启用或停用。停用保留凭据和配置，之后可以再启用；启用后检查连接再使用。移除是另一个动作 connectors.connection.remove。",
    kind: "operation", effect: "local_write", scheduling: "concurrent", permissions: [CONNECTOR_MANAGEMENT_WRITE],
    input_schema: { type: "object", properties: { connection_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" }, action: { type: "string", enum: ["enable", "disable"] } }, required: ["connection_id", "action"] }, output_schema: output } } as ActionDefinition,
  remove: { capability_id: "connectors.connection.remove", version: 1, operation: "command", action: { ...metadata,
    title: "移除连接", description: "按明确的连接移除，不能撤回：删除本产品持有的凭据与协议配置（本人自己装的程序不动），要再用须重新接入。保留业务成果；不表示已撤销服务端授权。只想暂时不用时用 connectors.connection.control 停用。",
    kind: "operation", effect: "destructive", scheduling: "concurrent", permissions: [CONNECTOR_MANAGEMENT_WRITE],
    input_schema: { type: "object", properties: { connection_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" } }, required: ["connection_id"] }, output_schema: output } } as ActionDefinition,
  availability: { capability_id: "connectors.connection.availability", version: 1, operation: "query", action: { ...offered, audiences: ["plugin"],
    title: "读取连接此刻是否可用", description: "只回答一条绑定给本插件的连接现在能不能被使用：已保存、已启用且授权没有断开。不联网检查，不返回账号、名称、服务或凭据；不存在或没有绑定给本插件的连接也只答不可用。给订阅了连接变化事件的插件用。",
    kind: "query", effect: "read", permissions: [HOST_CONNECTIONS_OBSERVE_PERMISSION],
    input_schema: { type: "object", properties: { connection_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" } }, required: ["connection_id"] },
    output_schema: { type: "object", properties: { connection_id: { type: "string" }, available: { type: "boolean" } }, required: ["connection_id", "available"] } } } as ActionDefinition<{ connection_id: string }, { connection_id: string; available: boolean }>,
  authorization: { capability_id: "connectors.authorization.read", version: 1, operation: "query", action: { ...metadata,
    title: "查看接入授权状态", description: "按本次授权请求 id 读取真实状态。关闭登录页不取消授权；connected 只表示连接提交，不能据此认定原任务完成。等待可由任务运行时检查此只读状态，不持续请求模型。",
    kind: "query", effect: "read", permissions: [CONNECTOR_MANAGEMENT_READ], input_schema: authorizationInput, output_schema: output } } as ActionDefinition,
  cancel: { capability_id: "connectors.authorization.cancel", version: 1, operation: "command", action: { ...metadata,
    title: "取消这次接入授权", description: "仅取消指定的待提交授权请求。已提交则如实返回 connected，不删除已有连接，不撤销服务端已独立授予的权限，也不停止其他任务。",
    kind: "operation", effect: "local_write", permissions: [CONNECTOR_MANAGEMENT_WRITE],
    input_schema: { ...authorizationInput, properties: { ...authorizationInput.properties, expected_status: { const: "prepared" } } }, output_schema: output } } as ActionDefinition,
};

export function connectorManagementHandlers(home: string, remember: ConnectorMcpDirectory["remember"], projectMcp: ProjectMcpManagementPort = noProjectMcp, inspect?: ConnectorActionInspector): ActionHandlerBinding[] {
  const binding = (definition: ActionDefinition, handle: ActionHandlerBinding["handle"]): ActionHandlerBinding => ({ capability_id: definition.capability_id, version: definition.version, handle });
  const authorization = (id: string) => {
    const result = connectorAuthorizationStatus(home, id);
    if (!result) throw managementErrors.authorization_unknown("授权记录已失效，请重新发起接入");
    return result;
  };
  const callerControl = (caller: Parameters<ActionHandlerBinding["handle"]>[0]) => ({
    signal: caller.signal,
    beforeEffect: () => caller.beforeEffect(),
    assertCurrent: () => requireSynchronous(caller.assert_authority_current?.()),
  });
  const change = async (caller: Parameters<ActionHandlerBinding["handle"]>[0], command: { connection_id: string; action: "enable" | "disable" | "remove" }) => {
    if (command.connection_id.startsWith("mcp-")) return manageProjectMcp(home, projectMcp, caller, command);
    await caller.beforeEffect();
    const result = controlConnectorConnection(home, command.connection_id, command.action);
    return command.action === "enable" ? { ...result, verification: await verifyEnabledConnection(home, command.connection_id, remember, callerControl(caller)) } : result;
  };
  return [
    binding(connectorManagementActions.catalog, async (_caller, input) => {
      const id = (input as { service_id?: string }).service_id;
      return { services: (await listConnectorSettingsCards(home)).filter(entry => !id || entry.connector_id === id) };
    }),
    binding(connectorManagementActions.list, async (caller, input) => {
      const service = (input as { service_id?: string }).service_id;
      // `revision` only tells a page that a row changed since it drew it; no action compares it (SUP-02).
      const revisions = withConnectorConnections(home, store => new Map(store.list(service).map(row => [row.connection_id, row.updated_at])), true) ?? new Map();
      const actions = await inspect?.(caller) ?? [];
      const projects = !service || service === "mcp-bearer" ? await listProjectMcpConnections(home, projectMcp, actions, caller) : [];
      return { connections: [...listConnectorConnectionViews(home, service).map(row => ({ ...row, revision: revisions.get(row.connection_id),
        status: describeConnectorStatus(home, row.connection_id, actions, caller) })), ...projects] };
    }),
    binding(connectorManagementActions.check, async (caller, input) => {
      const id = (input as { connection_id: string }).connection_id;
      if (id.startsWith("mcp-")) return manageProjectMcp(home, projectMcp, caller, { connection_id: id, action: "check" });
      return checkConnectorConnection(home, id, remember, callerControl(caller));
    }),
    // A plugin hears only about a connection bound to its own installation, in its installation slot or a record of its own space: the
    // person's other connections are Home-wide and not that space's (batch 113 P3). Anything else is answered as unusable, as an unknown one is.
    binding(connectorManagementActions.availability, (caller, input) => {
      const id = (input as { connection_id: string }).connection_id;
      return { connection_id: id, available: (withConnectorConnections(home, store => {
        const connection = store.get(id);
        return connection !== null && store.state(connection) === "connected";
      }, true) ?? false) && boundToCallingPlugin(home, caller, id) };
    }),
    binding(connectorManagementActions.control, (caller, input) => change(caller, input as { connection_id: string; action: "enable" | "disable" })),
    binding(connectorManagementActions.remove, (caller, input) => change(caller, { ...input as { connection_id: string }, action: "remove" })),
    binding(connectorManagementActions.authorization, (caller, input) => {
      const id = (input as { authorization_id: string }).authorization_id;
      requireConnectorInitiator(home, id, caller);
      return authorization(id);
    }),
    binding(connectorManagementActions.cancel, async (caller, input) => {
      const { authorization_id: id, expected_status } = input as { authorization_id: string; expected_status?: "prepared" };
      requireConnectorInitiator(home, id, caller);
      authorization(id); await caller.beforeEffect();
      return cancelConnectorAuthorization(home, id, expected_status)!;
    }),
  ];
}

/**
 * Whether this connection is bound to the calling plugin's own installation: its installation slot, or a record slot in the space it runs in.
 * The installation is the one the Host issued the call for (`host_plugin`, S-15), never one a caller carried in.
 */
function boundToCallingPlugin(home: string, caller: ActionCallContext, connectionId: string): boolean {
  const install = caller.host_plugin?.install_id;
  return install !== undefined && (withConnectorConnections(home, store => store.pluginBindings(connectionId)
    .some(row => row.install_id === install && (row.project_id === undefined || row.project_id === caller.project_id)), true) ?? false);
}

/**
 * Batch 113 P3 (统筹 12-05 ruling c): the person's connected services are Home-wide. A plugin uses one (its records, its MCP tools and
 * resources) only where the connection is bound to that plugin's own installation, or where the personal space ticks the space the plugin
 * runs in (the switch's reverse direction names connected services); the personal space's own plugins and the person are not narrowed.
 * Holding `connections:use` is asked separately, by the permission service, before the handler runs.
 */
export function requireConnectionForCaller(home: string, service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext,
  connectionId: string, capabilityId: string): void {
  if (caller.audience !== "plugin" || boundToCallingPlugin(home, caller, connectionId)) return;
  if (!pluginReachesPersonalSpace(service, caller, capabilityId)) throw new ActionError("actions.forbidden", "这条连接没有绑定给这个插件，个人空间也没有允许这个项目使用");
}

/**
 * `requireConnectionForCaller` before the handler starts, and again inside every `beforeEffect` it returns (C-09): the person unbinding the
 * connection or unticking the space in the personal space's settings stops the call before its next effect, with nothing written after.
 */
export function connectionEffectGuard(home: string, service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext & { beforeEffect(): Promise<void> },
  connectionId: string, capabilityId: string): () => Promise<void> {
  const check = () => requireConnectionForCaller(home, service, caller, connectionId, capabilityId);
  check();
  return async () => { await caller.beforeEffect(); check(); };
}

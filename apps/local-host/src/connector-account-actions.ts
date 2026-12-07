import { type ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { CONNECTOR_ACCOUNT_PERMISSIONS, CONNECTOR_PROVIDER_ID } from "./local-provider-permissions.js";
import { controlledConnectorFetch } from "@molis-ai/molis-work-plugin-sdk";
import { connectorAccountControl } from "./connector-oauth-targets.js";
import type { ActionClient, ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorUsagesAction, connectorUsagesHandler } from "./connector-usage-actions.js";
import { modelConnectionUsages, modelConnectionUsagesHandler } from "./model-connection-usages.js";
import { connectorCliActions, connectorCliHandlers } from "./connector-cli-actions.js";
import { connectorPluginSlotActions, connectorPluginSlotHandlers, connectorPluginSlotSwitch, connectorPluginSlotSwitchHandler, connectorPluginSlotUsages, connectorPluginSlotUsagesHandler, type PluginSlotDirectory } from "./connector-plugin-slot-actions.js";
import { connectorUsagesSwitchAction, connectorUsagesSwitchHandler } from "./connector-usage-switch.js";
import { modelProviderSwitch, modelProviderSwitchHandler } from "./model-provider-switch.js";
import { ActionError, defineErrorCodes, requireSynchronous, type ActionDefinition, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { accountDriver } from "./builtin-drivers.js";
import { withConnectorRequest } from "./connector-lifecycle.js";

import { resolveApiConnection } from "./connector-access.js";
import { ApiOAuthError, apiOAuthConnectionId, readApiOAuthAccount } from "./connector-api-oauth.js";
import { connectorManagementActions, connectorManagementHandlers } from "./connector-management-actions.js";
import { connectorRecordActions, connectorRecordHandlers } from "./connector-record-actions.js";
import { webSearchActions, webSearchHandlers } from "./web-search-actions.js";
import { connectorLocalActions, connectorLocalHandlers } from "./connector-local-actions.js";
import { connectorSetupAction, connectorSetupHandler } from "./connector-setup.js";
import { connectorSetupExecuteAction, connectorSetupExecuteHandler } from "./connector-setup-execute.js";
import { connectorSetupIntentAction, connectorSetupIntentHandler } from "./connector-setup-intent.js";
import { noProjectMcp, projectMcpUsages, projectMcpUsagesHandler, type ProjectMcpManagementPort } from "./connector-project-mcp.js";
import type { ConnectorMcpDirectory } from "./connector-mcp-actions.js";
import type { ConnectorActionInspector } from "./connector-status-view.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import { rememberConnectorCheck } from "./connector-observations.js";
import { refreshRefused } from "./connector-refresh-refusals.js";

export { CONNECTOR_PROVIDER_ID };

interface ConnectorAccount { connection_id: string; service_id: string; login: string; scopes?: string[]; account_id?: string }
const text = { type: "string" };
export const connectorAccountActions = {
  read: { capability_id: "connectors.account.read", version: 1, operation: "query", action: {
    title: "查看连接账号", description: "读取一条服务连接当前授权的账号身份（与 GitHub 的授权范围）；不返回凭据", kind: "query", effect: "read", scope: "home",
    scheduling: "concurrent", audiences: ["user", "agent", "mcp"], space: "home", permissions: ["connectors:account:read"], subject_kinds: ["connector"],
    input_schema: { type: "object", properties: { connection_id: { type: "string", pattern: "^[a-z0-9-]{1,80}$" } }, required: ["connection_id"] },
    output_schema: { type: "object", properties: { connection_id: text, service_id: text, login: text, scopes: { type: "array", items: text }, account_id: text },
      required: ["connection_id", "service_id", "login"] },
  } } as ActionDefinition<{ connection_id: string }, ConnectorAccount>,
};
export { CONNECTOR_ACCOUNT_PERMISSIONS };

const accountErrors = defineErrorCodes("connector.account", {
  unknown: "invalid", disconnected: "invalid", needs_auth: "invalid", configuration: "invalid", unavailable: "invalid",
});
const failed = (failure: string | undefined, message: string | undefined, fallback: string) =>
  failure === "needs_auth" ? accountErrors.needs_auth(message || fallback)
    : failure === "configuration" ? accountErrors.configuration(message || fallback) : accountErrors.unavailable(message || fallback);

/**
 * Account identity behind one connection, through the same resolver and provider calls its readers use. `oauthFetch` is for tests only:
 * how an OAuth connection's identity request is sent, `sendPublicHttps` otherwise.
 */
export async function readConnectorAccount(home: string, connectionId: string, control: ConnectorCallControl, oauthFetch?: typeof fetch): Promise<ConnectorAccount> {
  let access: Awaited<ReturnType<typeof resolveApiConnection>>;
  try { access = await resolveApiConnection(home, connectionId, control); }
  catch (error) {
    await control.beforeEffect(); control.current();
    if ((error instanceof ActionError && ["connector.connection.invalid","connector.connection.not_found","connector.connection.service_mismatch","connector.connection.disconnected"].includes(error.code)) && error.code === "connector.connection.not_found") throw accountErrors.unknown("没有这条连接");
    throw accountErrors.disconnected(error instanceof Error ? error.message : "连接不可用");
  }
  // The account changing or going away under the read is the account's refusal and keeps its code (ASC-25), as the check's write said it
  // before FI-C-02 moved the check in front of it; the caller's own cancellation and refusals pass as they are.
  const signal = control.signal;
  const keep = (error: unknown): never => {
    throw error instanceof ActionError || signal.aborted ? error : accountErrors.disconnected("读取期间连接已变化，请重新检查");
  };
  const account = (() => { try { return connectorAccountControl(home, connectionId, control); } catch (error) { return keep(error); } })();
  control = { signal: account.signal, current: () => { try { account.current(); } catch (error) { keep(error); } },
    beforeEffect: () => account.beforeEffect().catch(keep) };
  const service = access.connection.service_id;
  const identity = { connection_id: connectionId, service_id: service };
  // An OAuth connection of the generic flow is read by its declaration, the way its authorization read it (W5-11 §2.2).
  if (apiOAuthConnectionId(access.connection.credential_ref ?? undefined)) {
    try {
      const account = await readApiOAuthAccount(home, connectionId, control, async refresh => {
        if (refresh) access = await resolveApiConnection(home, connectionId, control, service, true);
        return access.token;
      }, { fetchImpl: oauthFetch });
      return { ...identity, login: account.label, account_id: account.account_id };
    } catch (error) {
      if (error instanceof ActionError || signal.aborted) throw error;
      throw error instanceof ApiOAuthError && error.refused ? accountErrors.needs_auth(error.message) : accountErrors.unavailable(error instanceof Error ? error.message : "无法读取账号");
    }
  }
  const whoami = accountDriver(service)?.identity;
  if (!whoami) throw accountErrors.unknown("这条连接的服务不提供账号读取");
  const read = () => whoami({ token: access.token, context: access.authExtras, fetch: controlledConnectorFetch(access.fetchImpl ?? globalThis.fetch, control) });
  let result = await read();
  await control.beforeEffect(); control.current();
  if (!result.ok && result.failure === "needs_auth" && access.connection.auth_method === "oauth") {
    try {
      access = await resolveApiConnection(home, connectionId, control, service, true);
      result = await read();
      await control.beforeEffect(); control.current();
    } catch { await control.beforeEffect(); control.current(); /* Keep the original account error. */ }
  }
  if (!result.ok) throw failed(result.failure, result.message, "无法读取账号");
  return { ...identity, login: result.login, ...(result.scopes ? { scopes: [...result.scopes] } : {}), ...(result.account_id ? { account_id: result.account_id } : {}) };
}

/** The connector owner registers account identity as a system action; connecting an account grants no other capability. */
export function connectorAccountActionProvider(home: string, remember: ConnectorMcpDirectory["remember"], projectMcp: ProjectMcpManagementPort = noProjectMcp, inspect?: ConnectorActionInspector, clientFor?: (caller: ActionCallContext) => ActionClient, pluginSlots?: PluginSlotDirectory,
  permissions?: Pick<UnifiedPermissionService, "check">): ActionProviderRegistration {
  return {
    provider: { provider_id: CONNECTOR_PROVIDER_ID, title: "服务连接", title_text: { owner: "workbench", key: "workbench.provider.connectors" }, kind: "system" },
    definitions: [connectorUsagesAction, projectMcpUsages, modelConnectionUsages, connectorPluginSlotUsages, connectorUsagesSwitchAction, modelProviderSwitch, connectorPluginSlotSwitch, ...Object.values(connectorAccountActions), ...Object.values(connectorManagementActions), ...Object.values(connectorRecordActions), ...Object.values(webSearchActions), connectorSetupAction, connectorSetupExecuteAction, connectorSetupIntentAction, ...Object.values(connectorLocalActions), ...Object.values(connectorCliActions), ...Object.values(connectorPluginSlotActions)],
    handlers: [connectorUsagesHandler(home, clientFor), projectMcpUsagesHandler(home, projectMcp, pluginSlots?.projectNames.bind(pluginSlots)), modelConnectionUsagesHandler(home), connectorPluginSlotUsagesHandler(home, pluginSlots), connectorUsagesSwitchHandler(home, clientFor), modelProviderSwitchHandler(home), connectorPluginSlotSwitchHandler(home, pluginSlots), { capability_id: connectorAccountActions.read.capability_id, version: connectorAccountActions.read.version,
      handle: async (caller, input) => {
        const id = (input as { connection_id: string }).connection_id;
        try {
          return await withConnectorRequest(home, id, caller.signal, async signal => {
            const row = withConnectorConnections(home, store => store.get(id), true), revision = row?.updated_at;
            // S-70: an account whose refresh was refused is not read with its old access token; the person logs in again first.
            if (row?.auth_method === "oauth" && refreshRefused(home, row)) throw accountErrors.needs_auth("这个账号的登录已失效，请重新登录");
            const current = () => {
              if (signal.aborted && !caller.signal?.aborted) throw accountErrors.disconnected("读取期间连接已变化，请重新检查");
              signal.throwIfAborted();
              requireSynchronous(caller.assert_authority_current?.());
            };
            await caller.beforeEffect();
            current();
            const result = await readConnectorAccount(home, id, {
              signal,
              beforeEffect: async () => {
                await caller.beforeEffect();
                current();
              },
              current,
            });
            await caller.beforeEffect();
            current();
            if (revision && !rememberConnectorCheck(home, id, { at: new Date().toISOString(), revision, outcome: "connected", authorization: "verified", account: { login: result.login, ...(result.account_id ? { account_id: result.account_id } : {}) }, ...(result.scopes?.length ? { scopes: result.scopes } : {}) })) throw accountErrors.disconnected("读取期间连接已变化，请重新检查");
            return result;
          });
        } catch (error) {
          if (!caller.signal?.aborted && error instanceof Error && error.message === "连接已改变，请重新执行") {
            throw accountErrors.disconnected("读取期间连接已变化，请重新检查");
          }
          throw error;
        }
      } }, ...connectorManagementHandlers(home, remember, projectMcp, inspect), ...connectorRecordHandlers(home, permissions), ...webSearchHandlers(home), connectorSetupHandler(home), connectorSetupExecuteHandler(home, remember), connectorSetupIntentHandler(home, remember), ...connectorLocalHandlers(home, remember), ...connectorCliHandlers(home), ...connectorPluginSlotHandlers(home, pluginSlots)],
  };
}
